// Fotos: entram reduzidas, existem só enquanto a oferta existe e não sobram no disco nem no banco.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-media-'));
process.env.STORAGE_DIR = dir;
process.env.SECRETS_DIR = path.join(dir, 'sem-segredos');
for (const k of ['DATABASE_URL', 'DISK_PERSISTS', 'RAILWAY_VOLUME_MOUNT_PATH']) delete process.env[k];

const { initStore, closeStore, listFiles, saveFile } = await import('../src/store.js');
const { loadConfig } = await import('../src/config.js');
await initStore();
await loadConfig();
const db = await import('../src/db.js');
const { saveMedia, MEDIA_DIR } = await import('../src/media.js');
const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#246' } }).png().toBuffer();
const settle = () => new Promise((r) => setTimeout(r, 100));

test.after(async () => {
  await closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('foto entra reduzida; arquivo que não é imagem fica como veio', async () => {
  const m = await sharp(fs.readFileSync(await saveMedia('grande', big))).metadata();
  assert.deepEqual([m.format, m.width, m.height], ['jpeg', 1280, 853]);
  assert.equal(fs.readFileSync(await saveMedia('../../fora', Buffer.from('lixo')), 'utf8'), 'lixo');
  assert.ok(fs.existsSync(path.join(MEDIA_DIR, 'fora.jpg')), 'o nome não escapa da pasta');
});

test('postou: a foto some do disco e do banco', async () => {
  const imagePath = await saveMedia('a', big);
  db.enqueue({ key: 'a', store: 'Shopee', title: 'A', link: 'https://x.com/a', manual: true, imagePath });
  assert.deepEqual(await listFiles('media/'), ['media/a.jpg']);
  db.markPosted(db.getQueue()[0], 'ok', { sentTo: ['g'] });
  await settle();
  assert.equal(fs.existsSync(imagePath), false);
  assert.deepEqual(await listFiles('media/'), []);
});

test('faxina: tira órfãs e fotos de barradas vencidas, e mantém as em uso e as recém-chegadas', async () => {
  const old = new Date(Date.now() - 3600e3);
  const mk = async (n) => {
    const f = await saveMedia(n, big);
    fs.utimesSync(f, old, old);
    return f;
  };
  const [used, orphan, expired] = [await mk('usada'), await mk('orfa'), await mk('vencida')];
  const fresh = await saveMedia('nova', big);
  db.enqueue({ key: 'u', store: 'Shopee', title: 'U', link: 'https://x.com/u', manual: true, imagePath: used });
  db.addBlocked({ key: 'v', store: 'Shopee', title: 'V', link: 'https://x.com/v', clone: true, receivedAt: Date.now() - 48 * 3600e3, imagePath: expired }, 'filtro');
  saveFile('media/orfa.jpg', Buffer.from('x'));
  saveFile('ml-gerador.txt', Buffer.from('login'));
  await db.cleanOrphanMedia(MEDIA_DIR);
  await settle();
  assert.deepEqual([used, fresh, orphan, expired].map((f) => fs.existsSync(f)), [true, true, false, false]);
  assert.equal(db.getBlocked()[0].imagePath, null);
  assert.deepEqual(await listFiles('media/'), ['media/usada.jpg']);
  assert.equal((await listFiles('ml-')).length, 1, 'a faxina só mexe nas fotos');
});

test('com disco permanente a foto não vai para o banco', () => {
  const code = `
    const s = await import('./src/store.js'); await s.initStore(); await (await import('./src/config.js')).loadConfig();
    const db = await import('./src/db.js'); const { saveMedia } = await import('./src/media.js');
    db.enqueue({ key: 'p', store: 'Shopee', title: 'P', link: 'https://x.com/p', manual: true, imagePath: await saveMedia('p', Buffer.from('x')) });
    console.log('N=' + (await s.listFiles('media/')).length + (await import('node:fs')).existsSync(db.getQueue()[0].imagePath)); process.exit(0);`;
  const env = { ...process.env, STORAGE_DIR: path.join(dir, 'vol'), RAILWAY_VOLUME_MOUNT_PATH: '/data' };
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: path.resolve(import.meta.dirname, '..'), env, encoding: 'utf8', stdio: 'pipe' });
  assert.match(out, /N=0true/);
});
