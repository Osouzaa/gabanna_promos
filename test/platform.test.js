// Plataforma: banco (SQLite numa pasta temporária), aprovação, histórico de alterações,
// assinatura dos webhooks e conversão de links novos. Sem WhatsApp e sem internet.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-plat-'));
process.env.STORAGE_DIR = dir;
process.env.SECRETS_DIR = path.join(dir, 'sem-segredos');
// TEST_DATABASE_URL=postgres://... roda a mesma bateria no PostgreSQL (limpa as tabelas antes).
if (process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  const { default: pg } = await import('pg');
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  await c.query('drop table if exists kv, offers, events, files cascade');
  await c.end();
} else delete process.env.DATABASE_URL;
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ magalu: { store: 'gabanna' }, posting: { approval: 'auto' } }));

const { initStore, flush, searchOffers, loadOffer, kvGet, kvSet, closeStore, dumpAll, restoreAll, checkBackup, saveOffer } = await import('../src/store.js');
const { config, loadConfig, saveConfig } = await import('../src/config.js');
await initStore();
await loadConfig();
const db = await import('../src/db.js');
await db.initDb();
const { redact } = await import('../src/audit.js');
const { sign } = await import('../src/webhooks.js');
const { extractItemId } = await import('../src/sources/mercadolivre.js');
const { toMagaluLink, magaluStoreId, detectStore } = await import('../src/sources/manual.js');

test.after(async () => {
  await closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

const offer = (n, extra = {}) => ({ key: `t:${n}`, store: 'Amazon', title: `Produto ${n}`, price: 10 + n, link: `https://www.amazon.com.br/dp/B0TEST000${n}`, ...extra });

test('config migrou do arquivo para o banco', async () => {
  assert.equal(config.posting.approval, 'auto');
  config.platform.name = 'Teste';
  saveConfig();
  await flush();
  assert.equal((await kvGet('config')).platform.name, 'Teste');
});

test('modo "só automáticas": copiada espera aprovação, manual vai direto', () => {
  assert.equal(db.enqueue(offer(1, { clone: true })), true);
  assert.equal(db.enqueue(offer(2, { manual: true })), true);
  assert.equal(db.enqueue(offer(3, { manual: true, webhook: 'n8n' })), true); // webhook conta como automática
  assert.equal(db.enqueue(offer(4, { clone: true, skipApproval: true })), true);
  const pending = db.pendingOffers().map((o) => o.key);
  assert.deepEqual(pending.sort(), ['t:1', 't:3']);
  // pendente não sai na fila de envio
  assert.ok(!db.orderedQueue('fifo').some((o) => o.approval === 'pending'));
  // a flag de pular aprovação não fica gravada na oferta
  assert.equal(db.getQueue().find((o) => o.key === 't:4').skipApproval, undefined);
});

test('não duplica a mesma oferta na fila', () => {
  assert.equal(db.enqueue(offer(1, { clone: true })), false);
});

test('aprovar e reprovar', async () => {
  const [a, b] = db.pendingOffers();
  db.approveOffer(a.id, { top: true });
  assert.equal(db.getOffer(a.id).approval, 'approved');
  assert.ok(db.getOffer(a.id).pinnedAt);
  db.rejectOffer(b.id, 'preço ruim');
  assert.equal(db.getOffer(b.id), undefined);
  const h = db.getHistory().find((x) => x.id === b.id);
  assert.equal(h.result, 'rejeitado');
  assert.equal(h.rejectReason, 'preço ruim');
  await flush();
  const saved = await loadOffer(b.id);
  assert.equal(saved.status, 'rejected');
  const r = await searchOffers({ status: 'rejected' });
  assert.equal(r.total, 1);
});

test('busca de produtos: ignora acento e maiúscula, aceita palavras soltas, loja e cupom, e ordena', async () => {
  const add = (id, title, x) => saveOffer({ id, title, store: 'Shopee', createdAt: Date.now(), ...x }, 'posted');
  add('b1', 'Tênis de Corrida Azul', { price: 90, oldPrice: 100 });
  add('b2', 'TENIS infantil', { price: 50, oldPrice: 200, coupon: 'PISANTE20' });
  add('b3', 'Meia 100% algodão', { store: 'Magalu' });
  const ids = async (o) => (await searchOffers(o)).items.map((i) => i.id);
  assert.deepEqual((await ids({ q: 'tenis' })).sort(), ['b1', 'b2']);
  assert.deepEqual(await ids({ q: 'corrida TÊNIS' }), ['b1']);
  assert.deepEqual(await ids({ q: 'pisante' }), ['b2']);
  assert.deepEqual(await ids({ q: 'meia magalu' }), ['b3']);
  assert.deepEqual(await ids({ q: '0%' }), ['b3'], 'o % é texto, não curinga');
  assert.deepEqual(await ids({ q: 'tenis', sort: 'preco' }), ['b2', 'b1']);
  assert.deepEqual(await ids({ q: 'tenis', sort: 'desconto' }), ['b2', 'b1']);
});

test('histórico de alterações esconde segredos e encurta textos grandes', () => {
  const out = redact({ appSecret: 'abc', password: 'x', next: 'nova', token: 't', curl: 'curl ...', imageData: 'data:...', name: 'ok', nested: { clientSecret: 's', list: [{ secret: 'z' }] }, big: 'a'.repeat(1000) });
  assert.equal(out.appSecret, '••••');
  assert.equal(out.password, '••••');
  assert.equal(out.next, '••••');
  assert.equal(out.token, '••••');
  assert.equal(out.curl, '••••');
  assert.equal(out.imageData, '••••');
  assert.equal(out.name, 'ok');
  assert.equal(out.nested.clientSecret, '••••');
  assert.equal(out.nested.list[0].secret, '••••');
  assert.ok(out.big.length < 340);
});

test('assinatura do webhook confere com HMAC-SHA256', () => {
  const body = JSON.stringify({ event: 'offer.posted', data: { id: 1 } });
  const expected = `sha256=${crypto.createHmac('sha256', 'segredo').update(body).digest('hex')}`;
  assert.equal(sign('segredo', body), expected);
});

test('Mercado Livre: aceita anúncio e página de produto nova (MLBU)', () => {
  assert.equal(extractItemId('https://produto.mercadolivre.com.br/MLB-1234567890-fone-_JM'), 'MLB1234567890');
  assert.equal(extractItemId('https://www.mercadolivre.com.br/p/MLB19876543'), 'MLB19876543');
  assert.equal(extractItemId('https://www.mercadolivre.com.br/tenis-adidas/up/MLBU3938404339'), 'MLBU3938404339');
  assert.equal(extractItemId('https://www.mercadolivre.com.br/ofertas'), null);
});

test('Magalu: link da loja e de outro parceiro viram o da sua loja', () => {
  assert.equal(magaluStoreId(), 'magazinegabanna');
  assert.equal(magaluStoreId('https://www.magazinevoce.com.br/magazineoutro/'), 'magazineoutro');
  assert.equal(detectStore('https://www.magazineluiza.com.br/x/p/abc123/'), 'Magalu');
  assert.equal(toMagaluLink('https://www.magazineluiza.com.br/air-fryer/p/abc123/ep/ebaf/'), 'https://www.magazinevoce.com.br/magazinegabanna/air-fryer/p/abc123/ep/ebaf/');
  assert.equal(toMagaluLink('https://www.magazinevoce.com.br/magazineoutro/air-fryer/p/abc123/'), 'https://www.magazinevoce.com.br/magazinegabanna/air-fryer/p/abc123/');
  assert.equal(toMagaluLink('https://www.magazineluiza.com.br/busca/air-fryer/'), null);
});

test('banco guarda e lê chave/valor', async () => {
  kvSet('teste:x', { a: 1, b: [1, 2] });
  await flush();
  assert.deepEqual(await kvGet('teste:x'), { a: 1, b: [1, 2] });
});

test('banco devolve texto, número e lista iguais ao que guardou', async () => {
  const casos = { 'teste:texto': 'ef57f7631e-abc', 'teste:num': 42, 'teste:lista': [1, 'dois', { tres: 3 }], 'teste:acento': 'promoção ⚠ ação' };
  for (const [k, v] of Object.entries(casos)) kvSet(k, v);
  await flush();
  for (const [k, v] of Object.entries(casos)) assert.deepEqual(await kvGet(k), v, k);
});

test('backup: leva configuração, ofertas e logins; deixa de fora WhatsApp e senha', async () => {
  kvSet('wa:creds', 'sessao-secreta');
  kvSet('auth:password', 'hash');
  kvSet('conn:ml', { token: 'abc' });
  saveOffer({ id: 'bk1', title: 'Oferta do backup', store: 'Amazon', link: 'https://x.test/1', createdAt: 1000 }, 'queued');
  await flush();
  const b = JSON.parse(JSON.stringify(await dumpAll()));
  assert.equal(b.format, 'gabanna-backup');
  assert.ok(!('wa:creds' in b.kv) && !('auth:password' in b.kv), 'sessão e senha não podem sair');
  assert.deepEqual(b.kv['conn:ml'], { token: 'abc' });
  const o = b.offers.find((x) => x.id === 'bk1');
  assert.equal(o.status, 'queued');
  // apaga e restaura
  kvSet('conn:ml', { token: 'outro' });
  saveOffer({ ...o, title: 'mudou' }, 'rejected');
  await flush();
  const r = await restoreAll(b);
  assert.ok(r.offers >= 1);
  assert.deepEqual(await kvGet('conn:ml'), { token: 'abc' });
  const back = await loadOffer('bk1');
  assert.equal(back.title, 'Oferta do backup');
  assert.equal(back.status, 'queued');
  assert.equal(await kvGet('wa:creds'), 'sessao-secreta', 'restaurar não mexe na sessão do WhatsApp daqui');
});

test('backup: recusa arquivo que não é backup ou que traz a sessão do WhatsApp', () => {
  assert.throws(() => checkBackup({}), /não é um backup/);
  assert.throws(() => checkBackup(null), /não é um backup/);
  assert.throws(() => checkBackup({ format: 'gabanna-backup', version: 9, kv: {} }), /Versão/);
  assert.throws(() => checkBackup({ format: 'gabanna-backup', version: 1, kv: { config: {} } }), /configuração válida/);
  const ok = { posting: { groups: [] }, clone: { sourceGroups: [] } };
  assert.throws(() => checkBackup({ format: 'gabanna-backup', version: 1, kv: { config: ok, 'wa:creds': 'x' } }), /não permitida/);
  assert.throws(() => checkBackup({ format: 'gabanna-backup', version: 1, kv: { config: ok }, offers: [{ id: 'a' }] }), /sem id ou status/);
  assert.equal(checkBackup({ format: 'gabanna-backup', version: 1, kv: { config: ok }, offers: [] }).kv, 1);
});

test('Instagram: conta só os posts automáticos das últimas 24 h e respeita o limite', async () => {
  const { ig, usage24h, dailyLimit } = await import('../src/instagram.js');
  const now = Date.now();
  ig.posts = [
    { ok: true, at: now - 1000, by: 'auto' },
    { ok: true, at: now - 2000, by: 'painel' },
    { ok: false, at: now - 3000, by: 'auto' }, // falhou: não conta
    { ok: true, at: now - 25 * 3600e3, by: 'auto' }, // fora da janela
  ];
  assert.deepEqual(usage24h(now), { posts24h: 2, auto24h: 1 });
  config.instagram = { ...(config.instagram || {}) };
  delete config.instagram.dailyLimit;
  assert.equal(dailyLimit(), 20, 'padrão');
  config.instagram.dailyLimit = 0;
  assert.equal(dailyLimit(), 0, '0 = sem limite');
  config.instagram.dailyLimit = 5;
  assert.equal(dailyLimit(), 5);
  ig.posts = [];
});

test('Instagram: no limite, a oferta não vai para o Instagram e o painel registra o motivo', async () => {
  const { ig, autoPublishInstagram } = await import('../src/instagram.js');
  const { bus } = await import('../src/events.js');
  const now = Date.now();
  ig.posts = Array.from({ length: 3 }, (_, i) => ({ ok: true, at: now - i * 1000, by: 'auto' }));
  config.instagram = { ...(config.instagram || {}), dailyLimit: 3 };
  config.alerts = { ...(config.alerts || {}), webhookUrl: '' };
  const seen = [];
  const on = (e) => seen.push(e);
  bus.on('event', on);
  autoPublishInstagram({ id: 'lim1', title: 'Produto no limite', store: 'Amazon', link: 'https://x.test' }, { name: 'x.jpg' });
  bus.off('event', on);
  assert.equal(seen.filter((e) => e.type === 'instagram.skipped').length, 1);
  assert.equal(seen.filter((e) => e.type === 'instagram.failed').length, 0, 'nem tentou publicar');
  ig.posts = [];
});

test('horário do grupo: dentro, fora, virando a noite e sem horário', async () => {
  const { groupOpen, groupAccepts } = await import('../src/format.js');
  const at = (h) => new Date(2026, 0, 5, h, 30);
  config.groupSettings = {
    'dia@g.us': { fromHour: 8, toHour: 22 },
    'noite@g.us': { fromHour: 20, toHour: 6 },
    'igual@g.us': { fromHour: 8, toHour: 8 },
    'solto@g.us': {},
  };
  assert.deepEqual([7, 8, 21, 22].map((h) => groupOpen('dia@g.us', at(h))), [false, true, true, false]);
  assert.deepEqual([19, 20, 23, 0, 5, 6, 12].map((h) => groupOpen('noite@g.us', at(h))), [false, true, true, true, true, false, false]);
  assert.equal(groupOpen('igual@g.us', at(3)), true, 'horas iguais = sempre');
  assert.equal(groupOpen('solto@g.us', at(3)), true);
  assert.equal(groupOpen('naoexiste@g.us', at(3)), true);
  // horário não faz o grupo "recusar" a loja: a oferta espera em vez de ser descartada
  assert.equal(groupAccepts('dia@g.us', 'Amazon'), true);
  config.groupSettings = {};
});

test('alterar a config não muda os padrões (DEFAULTS)', async () => {
  const { DEFAULTS } = await import('../src/config.js');
  const antes = JSON.stringify(DEFAULTS);
  config.alerts = config.alerts || {};
  config.alerts.webhookUrl = 'https://exemplo.test/segredo';
  config.posting.groups.push('x@g.us');
  config.platform.name = 'Outro nome';
  assert.equal(JSON.stringify(DEFAULTS), antes, 'DEFAULTS ficou igual');
  assert.ok(!JSON.stringify(DEFAULTS).includes('segredo'));
  config.alerts.webhookUrl = '';
  config.posting.groups.pop();
  config.platform.name = 'Teste';
});
