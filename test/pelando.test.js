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
const { refreshCoupons, feedView, draftCoupon, queueCoupon, noteSent, initCouponFeed, stopCouponFeed } = await import('../src/sources/coupon-feed.js');
const db = await import('../src/db.js');
const { ml } = await import('../src/sources/mercadolivre.js');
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

test('cupons dos grupos aparecem na lista mesmo com o Pelando bloqueado, inclusive os barrados antes', async () => {
  const aviso = (code) => `CUPOM NO MERCADO LIVRE 🚨\n\n🎟️ Código: \`${code}\`\n👉🏻 30% OFF limitado a R$ 60\n\nhttps://www.mercadolivre.com.br/social/outrapessoa`;
  db.addBlocked({ key: 'b1', store: 'Mercado Livre', title: 'CUPOM', originalText: aviso('ANTIGO30'), receivedAt: Date.now() - 3600e3 }, 'O link abre outro produto');
  db.addBlocked({ key: 'b2', store: 'Mercado Livre', title: 'CUPOM', originalText: aviso('VENCIDO30'), receivedAt: Date.now() - 48 * 3600e3 }, 'O link abre outro produto');
  await initCouponFeed();
  stopCouponFeed();
  const v = feedView();
  assert.equal(v.blocked, true);
  assert.deepEqual(v.items.map((x) => [x.code, x.benefit, x.origin, x.sent]), [['ANTIGO30', '30% OFF limitado a R$ 60', 'grupo', false]]);

  ml.params = [['matt_word', 'minha']];
  const d = await draftCoupon(v.items[0].id);
  assert.match(d.built.text, /ANTIGO30[\s\S]*Aproveite aqui: https:\/\/www\.mercadolivre\.com\.br\/ofertas\?matt_word=minha/);
  assert.equal((await queueCoupon(v.items[0].id)).ok, true);
  assert.equal(feedView().items[0].sent, true);
  db.recordCoupon({ code: 'NOVO30', store: 'Mercado Livre', title: '', link: '', notice: Date.now() });
  noteSent('Mercado Livre', ['NOVO30']);
  assert.equal(feedView().items.find((x) => x.code === 'NOVO30').sent, true);
});
