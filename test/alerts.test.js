// Avisos fora do painel: formato por serviço, sem repetir, e queda do WhatsApp. Sem internet.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-alert-'));
process.env.STORAGE_DIR = dir;
process.env.SECRETS_DIR = path.join(dir, 'sem-segredos');
delete process.env.DATABASE_URL;

const { config } = await import('../src/config.js');
const { pushAlert, alertOnce, alertsView, initAlerts, stopAlerts, buildAlertRequest } = await import('../src/alerts.js');
const { emit } = await import('../src/events.js');
const { wa } = await import('../src/whatsapp.js');

const got = [];
const srv = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    got.push({ url: req.url, headers: req.headers, body });
    res.statusCode = req.url.startsWith('/falha') ? 500 : 200;
    res.end('ok');
  });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;

test.after(() => {
  stopAlerts();
  srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
test.beforeEach(() => {
  got.length = 0;
  config.alerts = { enabled: true, to: '', webhookUrl: `${base}/hook`, whatsappDownMinutes: 5 };
});

test('aviso sai em JSON que Discord, Slack e Telegram entendem', async () => {
  const r = await pushAlert('⚠️ *Algo* parou', { level: 'error' });
  assert.equal(r.ok, true);
  const j = JSON.parse(got[0].body);
  assert.equal(j.text, 'Gabanna Promos: ⚠️ Algo parou'); // negrito do WhatsApp removido
  assert.match(j.content, /\*\*Gabanna Promos\*\*/);
  assert.equal(j.level, 'error');
});

test('ntfy recebe texto puro com título e prioridade; os outros recebem JSON', () => {
  const n = buildAlertRequest('https://ntfy.sh/meu-topico', '❌ *Caiu*', { level: 'error' });
  assert.equal(n.body, '❌ Caiu');
  assert.equal(n.headers.title, 'Gabanna Promos');
  assert.equal(n.headers.priority, 'high');
  assert.match(n.headers['content-type'], /text\/plain/);
  const d = buildAlertRequest('https://discord.com/api/webhooks/1/x', 'oi');
  assert.equal(d.headers['content-type'], 'application/json');
  assert.equal(JSON.parse(d.body).message, 'oi');
});

test('erro do serviço aparece com o código', async () => {
  config.alerts.webhookUrl = `${base}/falha`;
  const r = await pushAlert('x');
  assert.equal(r.ok, false);
  assert.equal(r.status, 500);
  assert.match(r.error, /HTTP 500/);
});

test('sem endereço configurado não envia nada', async () => {
  config.alerts.webhookUrl = '';
  assert.equal((await pushAlert('x')).ok, false);
  await alertOnce('sem-url', 'x');
  assert.equal(got.length, 0);
});

test('o mesmo aviso não repete antes do prazo, e desligado não envia', async () => {
  await alertOnce('repete', 'um');
  await alertOnce('repete', 'dois');
  assert.equal(got.length, 1);
  await alertOnce('repete', 'três', { everyMs: 0 });
  assert.equal(got.length, 2);
  config.alerts.enabled = false;
  await alertOnce('outro', 'x');
  assert.equal(got.length, 2);
});

test('a visão do painel não mostra o endereço inteiro (tem segredo)', () => {
  config.alerts.webhookUrl = 'https://discord.com/api/webhooks/123/SEGREDO';
  const v = alertsView();
  assert.equal(v.webhookHost, 'discord.com');
  assert.equal(v.hasWebhook, true);
  assert.ok(!JSON.stringify(v).includes('SEGREDO'));
});

test('WhatsApp fora por muito tempo gera aviso; voltar antes cancela', async () => {
  config.alerts.whatsappDownMinutes = 0.001; // ~60 ms
  initAlerts();
  wa.status = 'desconectado';
  emit('whatsapp.disconnected', 'WhatsApp desconectado');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(got.length, 1);
  assert.match(JSON.parse(got[0].body).message, /desconectado há mais de/);

  got.length = 0;
  emit('whatsapp.disconnected', 'WhatsApp desconectado');
  wa.status = 'conectado';
  emit('whatsapp.connected', 'WhatsApp conectado');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(got.filter((g) => /desconectado há/.test(g.body)).length, 0, 'voltou antes do prazo: sem aviso de queda');
  stopAlerts();
});
