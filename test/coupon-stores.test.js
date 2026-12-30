// Avisos de cupom da Shopee e da Magalu: viram post na hora, sempre com o SEU link. Sem internet.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-lojas-'));
process.env.STORAGE_DIR = dir;
process.env.SECRETS_DIR = path.join(dir, 'x');
delete process.env.DATABASE_URL;
const { config } = await import('../src/config.js');
const { processText } = await import('../src/clone.js');
const { parseLinkCoupon, namesProduct } = await import('../src/coupons.js');
const { feedView, draftCoupon } = await import('../src/sources/coupon-feed.js');
const { recordCoupon } = await import('../src/db.js');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

config.shopee.appId = '1';
config.shopee.secret = 's';
config.magalu = { store: 'magazineteste' };
let opens = 'https://shopee.com.br/m/cupons-do-dia?utm_source=outro'; // onde abre o link do grupo
let apiFails = false;
const short = [];
globalThis.fetch = async (url, init) => {
  if (/graphql/.test(url)) {
    if (apiFails) return Response.json({ errors: [{ message: 'System Error' }] });
    const m = JSON.parse(init.body).variables.url;
    short.push(m);
    return Response.json({ data: { generateShortLink: { shortLink: `https://s.shopee.com.br/meu${short.length}` } } });
  }
  return { url: opens, ok: true, text: async () => '' };
};
const L = 'https://s.shopee.com.br/deoutro';

test('Shopee com código: post com o seu link da página do cupom', async () => {
  const r = await processText({ text: `🔥 CUPOM SHOPEE LIBERADO\n\nCódigo: VALE15\nR$ 15 OFF em compras acima de R$ 79\n\n${L}\n\nEntre no grupo: https://chat.whatsapp.com/abc` });
  assert.equal(r.action, 'queue', r.reason);
  assert.deepEqual([r.offer.kind, r.offer.store, r.offer.coupon], ['cupom', 'Shopee', 'VALE15']);
  assert.equal(short.at(-1), 'https://shopee.com.br/m/cupons-do-dia', 'sem o rastreio de quem postou');
  assert.match(r.offer.text, /R\$ 15 OFF[\s\S]*VALE15[\s\S]*Aproveite aqui: https:\/\/s\.shopee\.com\.br\/meu/);
  assert.doesNotMatch(r.offer.text, /deoutro|chat\.whatsapp/);
});

test('Shopee sem código: resgate pela página; sem o seu link não vira cupom', async () => {
  const text = `CUPOM SHOPEE 🎟️\nR$ 20 OFF acima de R$ 99\nResgate aqui: ${L}`;
  const r = await processText({ text });
  assert.equal(r.offer.kind, 'cupom');
  assert.equal(r.offer.coupon, null);
  assert.match(r.offer.text, /✅ R\$ 20 OFF acima de R\$ 99[\s\S]*Resgate aqui: https:\/\/s\.shopee/);
  assert.doesNotMatch(r.offer.text, /Use o cupom/);
  opens = 'https://shopee.com.br/verify/captcha';
  assert.notEqual((await processText({ text })).offer?.kind, 'cupom', 'captcha: não promete um resgate que não abre');
  opens = 'https://shopee.com.br/m/cupons-do-dia';
});

test('oferta de produto com cupom continua sendo oferta de produto', async () => {
  opens = 'https://shopee.com.br/Fone-Bluetooth-i.123.456';
  const r = await processText({ text: `CUPOM ATIVO 🔥\nFone Bluetooth JBL Tune\nCupom: ABC10\n${L}` });
  assert.notEqual(r.offer?.kind, 'cupom');
  // aviso de cupom com um produto qualquer no link continua aviso
  const n = await processText({ text: `NOVO CUPOM SHOPEE\nCódigo: ABC11\n10% OFF limitado a R$ 30\nCorre que acaba\n${L}` });
  assert.equal(n.offer.kind, 'cupom');
  opens = 'https://shopee.com.br/m/cupons-do-dia';
  assert.equal(namesProduct('CUPOM\nAtive aqui e pesquise pelo produto desejado:'), false);
  assert.equal(parseLinkCoupon('CUPOM ATIVO\nTênis\nPor R$ 99'), null);
});

test('API da Shopee fora: com código sai sem link', async () => {
  apiFails = true;
  const r = await processText({ text: `CUPOM SHOPEE\nCódigo: FORA10\n10% OFF\n${L}` });
  assert.equal(r.offer.link, '');
  assert.doesNotMatch(r.offer.text, /https?:/);
  apiFails = false;
});

test('Magalu: abre a sua loja; sem a loja salva sai só o código', async () => {
  const text = 'CUPOM MAGALU\nCódigo: MAGA200\nR$ 200 OFF acima de R$ 2.000\nhttps://www.magazinevoce.com.br/magazineoutro/selecao/x';
  const r = await processText({ text });
  assert.deepEqual([r.offer.kind, r.offer.store, r.offer.link], ['cupom', 'Magalu', 'https://www.magazinevoce.com.br/magazineteste/']);
  config.magalu.store = '';
  const s = await processText({ text });
  assert.equal(s.offer.link, '');
  assert.doesNotMatch(s.offer.text, /magazineoutro/);
});

test('postar pela página Cupons usa o link que já é seu', async () => {
  recordCoupon({ code: 'VALE15', store: 'Shopee', title: 'R$ 15 OFF', link: 'https://s.shopee.com.br/meu1', notice: Date.now() });
  const it = feedView().items.find((x) => x.code === 'VALE15');
  const n = short.length;
  assert.equal((await draftCoupon(it.id)).built.link, 'https://s.shopee.com.br/meu1');
  assert.equal(short.length, n, 'não gera outro');
});
