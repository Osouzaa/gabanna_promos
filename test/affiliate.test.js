// Trava de comissão: nada sai com link de loja sem a sua identificação. WhatsApp e internet simulados.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-aff-'));
process.env.STORAGE_DIR = dir;
process.env.SECRETS_DIR = path.join(dir, 'x');
delete process.env.DATABASE_URL;
const { initStore, closeStore, kvSet } = await import('../src/store.js');
const { config } = await import('../src/config.js');
const { wa } = await import('../src/whatsapp.js');
const db = await import('../src/db.js');
const { ml } = await import('../src/sources/mercadolivre.js');
const { initGerador, saveGeradorCurl } = await import('../src/sources/mlgerador.js');
const { addManual } = await import('../src/sources/manual.js');
const { postNext } = await import('../src/scheduler.js');
const { linkProblem, affiliateProblem, initAffiliate } = await import('../src/affiliate.js');
await initStore();
test.after(async () => {
  await closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

const LONG = 'https://www.mercadolivre.com.br/social/eu?matt_word=minhatag&matt_tool=123&forceInApp=true&ref=abc';
let portal = null; // resposta do gerador do ML
let opens = {}; // para onde cada link curto abre
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (/createLink/.test(url)) return portal();
  if (/graphql/.test(url)) return Response.json({ data: { generateShortLink: { shortLink: 'https://s.shopee.com.br/meu' } } });
  if (String(url).startsWith('data:')) return realFetch(url, init);
  return { url: opens[url] || url, ok: true, status: 200, text: async () => '<html></html>' };
};
const out = [];
wa.status = 'conectado';
wa.sock = { user: { id: '5511999999999:1@s.whatsapp.net' }, sendMessage: async (jid, c) => (out.push({ jid, text: c.text || c.caption }), { key: { id: 'x' } }) };
const DEST = '1@g.us';
const posts = () => out.filter((x) => x.jid === DEST);
Object.assign(config.posting, { groups: [DEST], startHour: 0, endHour: 24, approval: 'off', maxPerDay: 1000 });
config.amazon.tag = 'eu-20';
config.magalu = { store: 'magazineeu' };
Object.assign(config.shopee, { appId: '1', secret: 's' });
config.mercadolivre.accountTag = 'minhatag';
const PROD = 'https://www.mercadolivre.com.br/tenis-legal/p/MLB1234567';
const queueMl = (n) => {
  db.enqueue({ key: `ml:${n}`, store: 'Mercado Livre', title: `Produto ${n}`, price: 50, link: `${PROD}${n}`, text: `Produto ${n}\n${PROD}${n}`, clone: true });
  return db.getQueue().find((o) => o.key === `ml:${n}`).id;
};

test('cada loja: só passa o link com a sua identificação', async () => {
  ml.params = [['matt_word', 'minhatag'], ['matt_tool', '123']];
  for (const url of [`${PROD}?matt_word=MINHATAG&matt_tool=123`, 'https://www.amazon.com.br/dp/B0ABCDEF12?tag=eu-20', 'https://www.magazinevoce.com.br/magazineeu/x/p/1/']) assert.equal(linkProblem(url), null, url);
  for (const url of [
    PROD, `${PROD}?matt_word=outro&matt_tool=123`, `${PROD}?matt_word=minhatag&matt_tool=9`, 'https://meli.la/deoutro',
    'https://www.amazon.com.br/dp/B0ABCDEF12', 'https://www.amazon.com.br/dp/B0ABCDEF12?tag=outro-20', 'https://amzn.to/abc',
    'https://www.magazinevoce.com.br/magazineoutro/x/p/1/', 'https://www.magazineluiza.com.br/x/p/1/',
    'https://s.shopee.com.br/deoutro', 'https://br.shein.com/x.html', 'nada',
  ]) assert.ok(linkProblem(url), url);
  ml.params = null;
});

test('texto livre: link de outra pessoa barra, convite do seu grupo não', () => {
  const o = { store: 'Amazon', link: 'https://www.amazon.com.br/dp/B0ABCDEF12?tag=eu-20' };
  assert.equal(affiliateProblem({ ...o, text: `Oi ${o.link}\nhttps://chat.whatsapp.com/meu` }), null);
  assert.deepEqual(affiliateProblem({ ...o, text: `Oi ${o.link}\n*https://amzn.to/outro*` }).urls, ['https://amzn.to/outro']);
  assert.equal(affiliateProblem({ kind: 'cupom', store: 'Shopee', link: '', text: 'Cupom ABC' }), null);
});

test('ML: sem identificação nenhuma o link puro não sai', async () => {
  const r = await postNext({ force: true, id: queueMl(1) });
  assert.equal(r.ok, false);
  assert.match(r.reason, /Sem comissão/);
  assert.equal(posts().length, 0);
  assert.equal(db.getBlocked()[0].key, 'ml:1');
  assert.equal(db.getQueue().length, 0);
});

test('ML: produto recusado vai para Barradas; sessão caída sai com a sua identificação', async () => {
  saveGeradorCurl(`curl 'https://www.mercadolivre.com.br/affiliate-program/api/linkbuilder/createLink' -H 'content-type: application/json' -b 'orgnickp=EU' --data-raw '{"urls":["x"],"tag":"minhatag"}'`);
  kvSet('ml:links', { 'minhatag:MLB999999': { short: 'https://meli.la/meu', long: LONG, at: Date.now() } });
  const { flush } = await import('../src/store.js');
  await flush();
  await initGerador();
  assert.equal(linkProblem('https://meli.la/meu'), null);

  portal = () => Response.json({ urls: [{ message: 'The condition is unknown' }] });
  const r = await postNext({ force: true, id: queueMl(2) });
  assert.equal(r.ok, false);
  assert.match(db.getBlocked()[0].blockedReason, /condition is unknown/);
  assert.equal(posts().length, 0);
  // "Postar mesmo assim": sai, e com a sua identificação
  const { offer } = db.releaseBlocked(db.getBlocked()[0].id);
  assert.equal((await postNext({ force: true, id: offer.id })).ok, true);
  assert.match(posts().at(-1).text, /MLB12345672\?matt_word=minhatag&matt_tool=123/);

  portal = () => new Response('{}', { status: 401 });
  assert.equal((await postNext({ force: true, id: queueMl(3) })).ok, true);
  assert.match(posts().at(-1).text, /MLB12345673\?matt_word=minhatag&matt_tool=123/);
});

test('link colado por você: o curto de outra pessoa vira o seu; loja sem conversão é barrada', async () => {
  opens = { 'https://amzn.to/outro': 'https://www.amazon.com.br/x/dp/B0ABCDEF12?tag=outro-20', 'https://bit.ly/x': 'https://www.amazon.com.br/dp/B0ABCDEF13?tag=outro-20' };
  assert.equal((await addManual({ link: 'https://amzn.to/outro' })).offer.link, 'https://www.amazon.com.br/dp/B0ABCDEF12?tag=eu-20');
  assert.equal((await addManual({ link: 'https://bit.ly/x' })).offer.link, 'https://www.amazon.com.br/dp/B0ABCDEF13?tag=eu-20');
  const s = await addManual({ link: 'https://s.shopee.com.br/deoutro' });
  assert.deepEqual([s.ok, s.offer.link], [true, 'https://s.shopee.com.br/meu']);
  const n = db.getQueue().length;
  const shein = await addManual({ link: 'https://br.shein.com/x.html' });
  assert.deepEqual([shein.ok, shein.blocked, db.getQueue().length], [false, true, n]);
  assert.match((await addManual({ link: 'https://br.shein.com/y.html' }, { dryRun: true })).problem, /Sem comissão/);
});

test('atualização: Shopee automática que já estava na fila continua valendo, a colada à mão não', async () => {
  await initAffiliate({ offers: [{ link: 'https://s.shopee.com.br/antiga' }, { link: 'https://s.shopee.com.br/colada', manual: true }] });
  assert.equal(linkProblem('https://s.shopee.com.br/antiga'), null);
  assert.ok(linkProblem('https://s.shopee.com.br/colada'));
});
