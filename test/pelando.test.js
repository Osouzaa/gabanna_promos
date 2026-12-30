// Pelando bloqueado (403 na hospedagem): aviso claro, sem insistir, e as outras fontes continuam.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-pel-'));
process.env.STORAGE_DIR = dir;
process.env.SECRETS_DIR = path.join(dir, 'x');
delete process.env.DATABASE_URL;
const calls = [];
const agents = new Set();
globalThis.fetch = async (url, init) => {
  agents.add(init?.headers?.['user-agent']);
  calls.push(String(url));
  if (String(url).includes('pelando')) return new Response('bloqueado', { status: 403 });
  return new Response('<rss><channel><item><title>Assunto qualquer</title><link>https://blog.exemplo.com/1</link><guid>1</guid><description>sem oferta</description></item></channel></rss>', { status: 200 });
};
const { initStore, closeStore } = await import('../src/store.js');
const { config } = await import('../src/config.js');
const { runRadar } = await import('../src/sources/radar.js');
const { refreshCoupons } = await import('../src/sources/coupon-feed.js');
await initStore();
test.after(async () => {
  await closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('radar: Pelando bloqueado não impede a leitura dos feeds RSS', async () => {
  config.radar = { ...config.radar, pelando: true, rss: [{ name: 'Blog', url: 'https://blog.exemplo.com/feed', enabled: true }] };
  const r = await runRadar({ manual: true });
  assert.match(r.error, /Pelando recusou/);
  assert.ok(calls.includes('https://blog.exemplo.com/feed'));
  assert.equal(r.results[0].source, 'Blog');
});

test('cupons: no 403 para na primeira página, sem repetir em cada loja', async () => {
  calls.length = 0;
  await refreshCoupons();
  assert.equal(calls.filter((u) => u.includes('pelando')).length, 1);
});

test('o robô se apresenta como robô, sem fingir ser navegador', () => {
  assert.deepEqual([...agents], ['GabannaPromos/1.0']);
});
