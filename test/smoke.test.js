// Fumaça: sobe a plataforma de verdade (banco temporário, sem WhatsApp conectado) e confere que
// as telas e todas as consultas respondem, que o login protege e que o backup sai sem segredos.
// Não precisa de internet para passar; só leva alguns segundos para ligar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-smoke-'));
const port = await new Promise((r) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const { port: p } = s.address();
    s.close(() => r(p));
  });
});
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, STORAGE_DIR: dir, SECRETS_DIR: path.join(dir, 'sem-segredos'), PORT: String(port), PANEL_HOST: '127.0.0.1', SESSION_SECRET: 'segredo-de-teste' };
delete env.DATABASE_URL;
// o administrador nasce pelo comando do PowerShell (aqui sem terminal, pelas variáveis)
execFileSync(process.execPath, ['scripts/admin.js'], { cwd: root, env: { ...env, ADMIN_EMAIL: 'dono@teste.com', ADMIN_PASSWORD: 'senha-de-teste-1' }, stdio: 'pipe' });
const child = spawn(process.execPath, ['src/index.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
child.stdout.on('data', (d) => (log += d));
child.stderr.on('data', (d) => (log += d));

const up = async () => {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${base}/health`)).ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
};
assert.ok(await up(), `a plataforma não ligou:\n${log.slice(-1500)}`);

test.after(async () => {
  child.kill();
  await new Promise((r) => child.once('exit', r));
  fs.rmSync(dir, { recursive: true, force: true });
});

let cookie = '';
const get = (p, headers = {}) => fetch(base + p, { headers: { cookie, ...headers }, redirect: 'manual' });

test('sem login nada abre (API responde 401, páginas mandam para o login)', async () => {
  assert.equal((await fetch(`${base}/api/queue`)).status, 401);
  const site = await fetch(`${base}/`, { redirect: 'manual' });
  assert.equal(site.status, 200, 'a apresentação é pública');
  assert.match(await site.text(), /<h1>/);
  const page = await fetch(`${base}/painel`, { redirect: 'manual' });
  assert.equal(page.status, 302);
  assert.match(page.headers.get('location'), /^\/login/);
  assert.equal((await fetch(`${base}/health`)).status, 200, 'a saúde fica aberta para a hospedagem');
  assert.equal((await fetch(`${base}/login`)).status, 200);
  assert.equal((await fetch(`${base}/assets/login-art.webp`)).status, 200, 'a arte da tela de login abre sem login');
  const session = await (await fetch(`${base}/api/session`)).json();
  assert.equal(session.setup, undefined, 'com administrador criado, a tela não mostra o primeiro acesso');
});

test('login errado é recusado e o certo entra', async () => {
  const bad = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: 'dono@teste.com', password: 'errada' }) });
  assert.equal(bad.status, 401);
  const ok = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: 'dono@teste.com', password: 'senha-de-teste-1' }) });
  assert.equal(ok.status, 200);
  cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.match(cookie, /^gp_session=/);
});

test('todas as telas e módulos do painel carregam', async () => {
  const pages = fs.readdirSync(path.join(root, 'public/assets/pages')).filter((f) => f.endsWith('.js'));
  assert.ok(pages.length >= 10);
  for (const f of ['/', '/painel', '/assets/app.js', '/assets/core.js', '/assets/app.css', ...pages.map((p) => `/assets/pages/${p}`)]) {
    const r = await get(f);
    assert.equal(r.status, 200, f);
    assert.ok((await r.text()).length > 100, `${f} vazio`);
  }
});

test('página pública: mostra os links salvos no painel e recusa endereço estranho', async () => {
  const save = (body) => fetch(`${base}/api/settings/platform`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const site = async () => (await fetch(`${base}/`)).text();
  assert.doesNotMatch(await site(), /chat\.whatsapp\.com|\{\{/, 'sem link salvo não há botão do grupo');
  assert.equal((await save({ name: 'Loja <b>X</b>', groupUrl: 'https://chat.whatsapp.com/AbC123' })).status, 200);
  const page = await site();
  assert.match(page, /href="https:\/\/chat\.whatsapp\.com\/AbC123"/);
  assert.doesNotMatch(page, /<b>X<\/b>/, 'o nome não vira HTML');
  for (const groupUrl of ['javascript:alert(1)', 'https://chat.whatsapp.com.golpe.com/x', 'https://golpe.com/'])
    assert.equal((await save({ groupUrl })).status, 400, groupUrl);
  assert.match(await site(), /AbC123/, 'o link recusado não apaga o que valia');
  await save({ name: '', groupUrl: '' });
});

test('arquivos do painel: a versão atual fica guardada no navegador; uma antiga não', async () => {
  const page = await (await get('/painel')).text();
  const v = page.match(/"\/assets\/(v-[0-9a-f]{10})\/app\.js"/)?.[1];
  assert.ok(v, 'a página aponta para a versão');
  const now = await fetch(`${base}/assets/${v}/pages/queue.js`);
  assert.equal(now.status, 200);
  assert.match(now.headers.get('cache-control'), /immutable/);
  const old = await fetch(`${base}/assets/v-0000000000/core.js`);
  assert.equal(old.status, 200, 'painel aberto durante a atualização continua funcionando');
  assert.equal(old.headers.get('cache-control'), 'no-cache');
  assert.equal((await get('/thumb/nao-existe.jpg')).status, 404);
  assert.equal((await fetch(`${base}/thumb/x.jpg`, { redirect: 'manual' })).status, 302, 'foto só com login');
});

test('todas as consultas do painel respondem JSON sem erro', async () => {
  const routes = [
    '/api/overview', '/api/status', '/api/queue', '/api/blocked', '/api/history', '/api/report', '/api/products', '/api/approvals', '/api/groups',
    '/api/group-settings', '/api/stores', '/api/filters', '/api/template', '/api/coupons', '/api/coupon-rules', '/api/senders', '/api/remote',
    '/api/connections', '/api/webhooks', '/api/radar', '/api/instagram', '/api/events', '/api/account', '/api/config', '/api/settings/alerts',
    '/api/settings/message', '/api/users', '/api/session', '/api/meta', '/api/clicks', '/api/sequence',
  ];
  const falhas = [];
  for (const r of routes) {
    const res = await get(r);
    const type = res.headers.get('content-type') || '';
    if (res.status >= 500 || (res.status === 200 && !type.includes('json'))) falhas.push(`${r} → ${res.status} ${type}`);
    else if (res.status === 404) falhas.push(`${r} → 404 (rota sumiu?)`);
  }
  assert.deepEqual(falhas, [], falhas.join('\n'));
});

test('o backup baixado não leva a sessão do WhatsApp nem a senha, e confere ao restaurar', async () => {
  const res = await get('/api/backup');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition') || '', /gabanna-backup-.*\.json/);
  const b = await res.json();
  assert.equal(b.format, 'gabanna-backup');
  assert.deepEqual(Object.keys(b.kv).filter((k) => /^(wa|auth):/.test(k)), []);
  const chk = await fetch(`${base}/api/backup/restore`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ check: true, backup: b }) });
  assert.equal(chk.status, 200);
  assert.equal((await chk.json()).ok, true);
});

test('o histórico de alterações registra quem mudou o quê, sem a senha', async () => {
  const r = await fetch(`${base}/api/settings/alerts`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true, whatsappDownMinutes: 7, webhookUrl: 'https://discord.com/api/webhooks/1/SEGREDO' }) });
  assert.equal(r.status, 200);
  let list = [];
  let e;
  for (let i = 0; i < 20 && !e; i++) {
    await new Promise((r) => setTimeout(r, 150)); // o histórico é gravado no banco logo depois da resposta
    list = await (await get('/api/events?type=audit.&limit=20')).json();
    e = list.find((x) => /avisos/i.test(x.message));
  }
  assert.ok(e, 'a mudança dos avisos aparece no histórico');
  assert.equal(e.data.user, 'dono@teste.com');
  assert.ok(!JSON.stringify(list).includes('SEGREDO'), 'o endereço secreto não vai para o histórico');
  const cfg = await (await get('/api/config')).json();
  assert.ok(!JSON.stringify(cfg).includes('SEGREDO'), 'o editor de JSON mostra o endereço mascarado');
});

test('leitor não chega ao que é do administrador, nem mudando as maiúsculas do endereço', async () => {
  const json = { 'content-type': 'application/json' };
  const c = await (await fetch(`${base}/api/users`, { method: 'POST', headers: { ...json, cookie }, body: JSON.stringify({ name: 'leitor@teste.com', role: 'leitor' }) })).json();
  const r = await fetch(`${base}/api/invite/${c.user.inviteToken}`, { method: 'POST', headers: json, body: JSON.stringify({ password: 'senha-do-leitor' }) });
  const leitor = r.headers.get('set-cookie').split(';')[0];
  const see = (p) => fetch(base + p, { headers: { cookie: leitor }, redirect: 'manual' });
  assert.equal((await see('/api/queue')).status, 200, 'o leitor está mesmo logado');
  for (const p of ['/api/backup', '/api/users', '/api/webhooks', '/api/backup/']) assert.equal((await see(p)).status, 403, p);
  for (const p of ['/API/backup', '/api/Backup', '/api/Users', '/Api/WEBHOOKS']) assert.ok([403, 404].includes((await see(p)).status), p);
  // conectar conta de loja: volta para o painel com o aviso; o administrador passa
  for (const p of ['mercadolivre/start', 'mercadolivre/callback', 'instagram/start', 'instagram/callback']) {
    assert.match(decodeURIComponent((await see(`/oauth/${p}`)).headers.get('location')), /só para o administrador/, p);
    assert.doesNotMatch(decodeURIComponent((await get(`/oauth/${p}`)).headers.get('location')), /só para o administrador/, p);
  }
});

test('a imagem Docker leva o comando que cria o administrador', () => {
  assert.match(fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8'), /^COPY scripts\/admin\.js /m);
  const ignore = fs.readFileSync(path.join(root, '.dockerignore'), 'utf8').split(/\r?\n/);
  assert.ok(!ignore.includes('scripts') && ignore.includes('!scripts/admin.js'));
});
