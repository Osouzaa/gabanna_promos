// Sessão do WhatsApp no banco e decisão do que fazer quando a conexão fecha (sem usar a internet).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-wpp-'));
process.env.STORAGE_DIR = dir;
process.env.SECRETS_DIR = path.join(dir, 'sem-segredos');
delete process.env.DATABASE_URL;

const { initStore, closeStore, flush, kvList, kvSet } = await import('../src/store.js');
await initStore();
const { useDbAuthState } = await import('../src/waauth.js');
const { wa, handleClose, stopWhatsApp } = await import('../src/whatsapp.js');

test.after(async () => {
  stopWhatsApp();
  await closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sessão: guarda e devolve as chaves, e não guarda o segredo de cada mensagem', async () => {
  const { state, saveCreds } = await useDbAuthState();
  const bytes = Buffer.from([1, 2, 3]);
  await saveCreds();
  await state.keys.set({ session: { '55119.0': bytes }, 'device-list': { 55119: ['0', '1'] }, 'message-secret': { 'g|u|m1': { secret: bytes } } });
  assert.deepEqual(Buffer.from((await state.keys.get('session', ['55119.0']))['55119.0']), bytes);
  assert.deepEqual((await state.keys.get('device-list', ['55119']))['55119'], ['0', '1']);
  await flush();
  const saved = (await kvList('wa:')).map((r) => r.k);
  assert.ok(saved.includes('wa:creds.json') && saved.includes('wa:session-55119.0.json'));
  assert.ok(!saved.some((k) => k.includes('message-secret')), 'encheria o banco nos grupos de promoção');
  await state.keys.set({ session: { '55119.0': null } });
  assert.equal((await state.keys.get('session', ['55119.0']))['55119.0'], null);
});

test('queda da conexão: erro 500 do servidor nunca faz o robô desistir nem apaga a sessão', async () => {
  kvSet('wa:creds.json', '{}');
  for (let i = 0; i < 6; i++) {
    wa.nextRetryAt = null;
    handleClose(500, true);
    assert.ok(wa.nextRetryAt > Date.now(), `tentativa ${i + 1} agenda outra`);
  }
  assert.match(wa.lastDisconnect.reason, /servidor do WhatsApp/);
  await flush();
  assert.equal((await kvList('wa:creds')).length, 1);
});

test('queda da conexão: número recusado para; aparelho removido apaga a sessão e pede QR novo', async () => {
  stopWhatsApp();
  handleClose(403, true);
  assert.equal(wa.nextRetryAt, null);
  await handleClose(401, true);
  assert.ok(wa.nextRetryAt > Date.now());
  assert.equal((await kvList('wa:')).length, 0);
});
