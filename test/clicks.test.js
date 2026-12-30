// Contagem de cliques: só nos grupos escolhidos, um código por grupo, sem robô e sem repetir pessoa.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-click-'));
process.env.STORAGE_DIR = dir;
process.env.SECRETS_DIR = path.join(dir, 'x');
delete process.env.DATABASE_URL;
const { initStore, closeStore, flush } = await import('../src/store.js');
const { config } = await import('../src/config.js');
const C = await import('../src/clicks.js');
await initStore();
test.after(async () => {
  await closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

const BASE = 'https://promos.teste';
const offer = { id: 'o1', title: 'Fone', store: 'Shopee', link: 'https://s.shopee.com.br/abc' };
const visit = (url, { ua = 'Mozilla/5.0 (iPhone)', ip = '1.1.1.1', method = 'GET' } = {}) => {
  let to;
  C.clickRoute({ params: { code: url.split('/r/')[1] }, method, ip, get: () => ua }, { set() {}, redirect: (_s, u) => (to = u) });
  return to;
};

test('desligada, em http, na Amazon ou em grupo fora da lista o link não muda', () => {
  config.clicks = { groups: [] };
  assert.equal(C.trackOffer(offer, BASE)('g1'), offer.link);
  config.clicks = { groups: ['g1', 'g2'] };
  assert.equal(C.trackOffer(offer, BASE)('g9'), offer.link);
  assert.equal(C.trackOffer(offer, 'http://localhost:3000')('g1'), offer.link);
  assert.equal(C.trackOffer(offer, '')('g1'), offer.link);
  for (const host of ['gabanna-promos-production.up.railway.app', 'gabanna.onrender.com']) assert.equal(C.trackOffer(offer, `https://${host}`)('g1'), offer.link, 'endereço da hospedagem não vai para o grupo');
  assert.equal(C.trackOffer({ ...offer, store: 'Amazon' }, BASE)('g1'), offer.link);
});

test('conta por grupo e loja, separa pessoas, ignora robôs e sobrevive a reinício', async () => {
  const link = C.trackOffer(offer, BASE);
  const [a, b] = [link('g1'), link('g2')];
  assert.match(a, /^https:\/\/promos\.teste\/r\/[a-f0-9]{10}0$/);
  assert.notEqual(a, b);
  assert.equal(link('g1'), a, 'o mesmo grupo mantém o link');
  assert.equal(visit(a), offer.link);
  visit(a);
  visit(a, { ip: '2.2.2.2' });
  visit(b);
  for (const ua of ['WhatsApp/2.23', 'facebookexternalhit/1.1', 'Googlebot', '']) assert.equal(visit(a, { ua }), offer.link);
  visit(a, { method: 'HEAD' });
  await flush();
  await C.initClicks();
  const r = C.clicksReport(7);
  assert.deepEqual(r.total, { clicks: 4, people: 3 });
  assert.deepEqual(r.groups, { g1: { clicks: 3, people: 2 }, g2: { clicks: 1, people: 1 } });
  assert.deepEqual(r.stores, { Shopee: { clicks: 4, people: 3 } });
  assert.equal(r.byDay.length, 7);
  assert.equal(r.byDay.at(-1).clicks, 4);
  C.pruneClicks(Date.now() + 91 * 864e5);
  assert.equal(visit(a), '/', 'link vencido vai para a página inicial');
});

test('código inventado não leva para fora do site', () => {
  for (const c of ['xx', '0123456789' + '0', 'https:%2F%2Fgolpe.com']) assert.equal(visit(`${BASE}/r/${c}`), '/');
});
