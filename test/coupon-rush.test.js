// Cupom que chega num grupo sai na hora: não espera fila, intervalo nem limite do dia. WhatsApp simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-rush-'));
process.env.STORAGE_DIR = dir;
process.env.SECRETS_DIR = path.join(dir, 'x');
delete process.env.DATABASE_URL;
const { initStore, closeStore } = await import('../src/store.js');
const { config } = await import('../src/config.js');
const { wa } = await import('../src/whatsapp.js');
const db = await import('../src/db.js');
const { handleMessage } = await import('../src/clone.js');
const { nextCoupon, startScheduler, stopScheduler } = await import('../src/scheduler.js');
await initStore();
test.after(async () => {
  await stopScheduler();
  await closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

const DEST = '1@g.us';
const DONO = '5511999999999@s.whatsapp.net';
const aviso = (code) => `CUPOM NO MERCADO LIVRE 🚨\n\n🎟️ Código: \`${code}\`\n👉🏻 30% OFF limitado a R$ 60\n\nhttps://www.mercadolivre.com.br/social/outrapessoa`;
const chega = (code, at = Date.now()) => handleMessage({}, { key: { remoteJid: 'origem@g.us', id: code }, message: { conversation: aviso(code) }, messageTimestamp: Math.floor(at / 1000) });

test('cupom passa na frente e avisa o dono; vencido e pausado não saem', async () => {
  const out = [];
  wa.status = 'conectado';
  wa.sock = { user: { id: '5511999999999:1@s.whatsapp.net' }, sendMessage: async (jid, c) => (out.push({ jid, text: c.text || c.caption, image: c.image && fs.readFileSync(c.image.url) }), { key: { id: 'x' } }) };
  Object.assign(config.clone, { sourceGroups: ['origem@g.us'] });
  Object.assign(config.posting, { groups: [DEST], startHour: 0, endHour: 24, intervalMinutes: 60, intervalMaxMinutes: 0, instant: false, maxPerDay: 1, paused: true, approval: 'off' });
  config.shopee.searchEveryMinutes = 1e6;
  db.recordCoupon({ code: 'X', store: 'Shopee', title: '', link: '' });

  await chega('VELHO30', Date.now() - 3 * 3600e3);
  assert.equal(nextCoupon(), undefined, 'aviso de 3 h atrás não vale mais');

  await chega('AGORA30');
  assert.equal(nextCoupon().coupon, 'AGORA30');
  startScheduler();
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(out.length, 0, 'pausado: não sai');

  // já postou o máximo do dia e o intervalo é de 1 hora: o cupom sai mesmo assim, a oferta comum não
  db.enqueue({ key: 'p0', store: 'Shopee', title: 'Oferta A', link: 'https://s.shopee.com.br/a', manual: true });
  db.markPosted(db.getQueue().find((o) => o.key === 'p0'), 'ok', {});
  db.enqueue({ key: 'p1', store: 'Shopee', title: 'Oferta B', link: 'https://s.shopee.com.br/b', manual: true });
  config.posting.paused = false;
  await new Promise((r) => setTimeout(r, 2500));
  assert.match(out.find((x) => x.jid === DEST)?.text || '', /AGORA30/);
  assert.equal(out.filter((x) => x.jid === DEST).length, 1);
  const img = await sharp(out.find((x) => x.jid === DEST).image).metadata();
  assert.deepEqual([img.format, img.width, img.height], ['jpeg', 1080, 1080], 'sai com a imagem do cupom');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'data', 'cards')), [], 'a imagem é apagada depois do envio');
  assert.match(out.find((x) => x.jid === DONO)?.text || '', /Chegou cupom e já postei em 1 grupo/);
  assert.equal(db.getQueue().some((o) => o.key === 'p1'), true);
});

test('imagem do cupom: destaca o desconto e nunca inventa um valor', async () => {
  const { couponHeadline, couponSvg } = await import('../src/coupon-card.js');
  for (const [text, big, rest] of [
    ['30% OFF limitado a R$ 60', '30% OFF', 'limitado a R$ 60'],
    ['R$ 15 OFF em compras acima de R$ 79', 'R$ 15 OFF', 'em compras acima de R$ 79'],
    ['Cupom Magalu R$ 200 OFF em R$ 2.000', 'R$ 200 OFF', 'em R$ 2.000'],
    ['Só no app: 20% de desconto', '20% OFF', 'Só no app: 20% de desconto'],
    ['10% de cashback', '10% CASHBACK', ''],
    ['Frete grátis acima de R$ 19', 'FRETE GRÁTIS', 'acima de R$ 19'],
    ['Válido em compras acima de R$ 99', null, 'Válido em compras acima de R$ 99'],
    ['', null, ''],
  ]) assert.deepEqual(couponHeadline(text), { big, rest }, text);
  const svg = couponSvg({ store: 'Shopee', coupons: [{ code: 'A<B', benefit: '' }], title: 'Cupom Shopee: A<B' }, '#fff', '#000');
  assert.match(svg, /CUPOM NOVO/);
  assert.doesNotMatch(svg, /A<B/);
});
