// Acesso e permissões: cada pessoa com e-mail e senha próprios, sem senha padrão; só o administrador
// cria acessos (por convite); a sessão some quando a pessoa sai; e o que cada papel pode fazer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-auth-'));
process.env.STORAGE_DIR = dir;
process.env.SECRETS_DIR = path.join(dir, 'sem-segredos');
delete process.env.DATABASE_URL;

const { initStore, closeStore, kvGet, kvSet, flush } = await import('../src/store.js');
const { loadConfig } = await import('../src/config.js');
await initStore();
await loadConfig();
const A = await import('../src/auth.js');
await A.initAuth();

test.after(async () => {
  await closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

const fakeRes = () => {
  const r = { code: 200, headers: {}, body: null };
  r.status = (c) => ((r.code = c), r);
  r.json = (b) => ((r.body = b), r);
  r.setHeader = (k, v) => (r.headers[k] = v);
  return r;
};
const fakeReq = (over = {}) => {
  const r = { headers: {}, socket: { remoteAddress: '10.0.0.5' }, ip: '10.0.0.5', body: {}, method: 'GET', originalUrl: '/api/queue', ...over };
  r.path = r.originalUrl.split('?')[0];
  return r;
};
const tryLogin = async (user, password) => {
  const res = fakeRes();
  await A.login(fakeReq({ body: { user, password } }), res);
  const cookie = res.headers['Set-Cookie']?.match(/gp_session=([^;]*)/)?.[1];
  return { res, cookie: cookie ? decodeURIComponent(cookie) : null };
};
const as = (cookie, over = {}) => fakeReq({ headers: { cookie: `gp_session=${encodeURIComponent(cookie)}` }, ...over });
const run = (req) => {
  const res = fakeRes();
  let passed = false;
  A.requireAuth(req, res, () => (passed = true));
  if (!passed) return { allowed: false, res };
  let ok = false;
  A.authorize(req, res, () => (ok = true));
  return { allowed: ok, res, user: req.user };
};
const call = (fn, token, body) => {
  const res = fakeRes();
  fn(fakeReq({ params: { token }, body }), res);
  return res;
};

test('sem administrador ninguém entra, nem pelo próprio PC', async () => {
  assert.equal(A.hasAdmin(), false);
  assert.equal((await tryLogin('', '')).cookie, null);
  assert.equal((await tryLogin('admin', 'admin')).cookie, null, 'não existe senha padrão');
  assert.equal(run(fakeReq({ socket: { remoteAddress: '127.0.0.1' } })).allowed, false, 'localhost também precisa de login');
});

test('hospedagem: o primeiro administrador cria a senha por um link de uso único', async () => {
  assert.equal(A.firstAdminInvite(''), null);
  const velho = A.firstAdminInvite('dono@teste.com');
  const novo = A.firstAdminInvite('dono@teste.com'); // reiniciou antes de usar
  assert.equal(call(A.inviteInfo, velho).code, 404, 'só o último link vale');
  assert.equal((await tryLogin('dono@teste.com', '')).cookie, null);
  assert.equal(call(A.acceptInvite, novo, { password: 'senha-do-link-1' }).body.ok, true);
  assert.equal(A.hasAdmin(), true);
  assert.equal(A.firstAdminInvite('outro@teste.com'), null, 'com administrador, não gera mais nada');
});

test('o administrador é criado pelo comando e valida e-mail e senha', () => {
  assert.throws(() => A.saveAdmin('sem-arroba', 'principal-123'), /e-mail válido/);
  assert.throws(() => A.saveAdmin('dono@teste.com', 'curta'), /8 caracteres/);
  const u = A.saveAdmin('Dono@Teste.com', 'principal-123');
  assert.equal(u.name, 'dono@teste.com');
  assert.equal(u.role, 'admin');
  assert.ok(!('hash' in u), 'o hash nunca sai');
  assert.equal(A.hasAdmin(), true);
});

test('cadastro valida e-mail, papel e duplicidade (e a senha, se vier)', () => {
  assert.throws(() => A.addUser({ name: 'm', role: 'operador' }), /Nome de acesso/);
  assert.throws(() => A.addUser({ name: 'dono@teste.com', role: 'operador' }), /Já existe/);
  assert.throws(() => A.addUser({ name: 'maria@teste.com', password: 'curta', role: 'operador' }), /8 caracteres/);
  assert.throws(() => A.addUser({ name: 'maria@teste.com', role: 'chefe' }), /Papel inválido/);
  const u = A.addUser({ name: 'Maria@Teste.com', password: 'senhaforte1', role: 'operador' });
  assert.equal(u.name, 'maria@teste.com');
  assert.ok(!('hash' in u));
  A.addUser({ name: 'joao@teste.com', password: 'senhaforte2', role: 'leitor' });
  assert.throws(() => A.addUser({ name: 'MARIA@teste.com', role: 'leitor' }), /Já existe/);
  assert.equal(A.listUsers().length, 3);
});

test('login: cada pessoa entra só com a própria senha', async () => {
  assert.ok((await tryLogin('dono@teste.com', 'principal-123')).cookie);
  assert.ok((await tryLogin(' Dono@Teste.com ', 'principal-123')).cookie, 'ignora maiúsculas e espaços');
  assert.ok((await tryLogin('maria@teste.com', 'senhaforte1')).cookie);
  assert.equal((await tryLogin('maria@teste.com', 'errada!!!')).res.code, 401);
  assert.equal((await tryLogin('maria@teste.com', 'principal-123')).res.code, 401, 'senha do admin não abre a conta da Maria');
  assert.equal((await tryLogin('admin', 'principal-123')).res.code, 401, 'não existe usuário "admin" padrão');
  assert.equal((await tryLogin('', 'principal-123')).res.code, 401);
  assert.equal((await tryLogin('ninguem@teste.com', 'senhaforte1')).res.code, 401);
});

test('permissões: administrador, operador e leitor', async () => {
  const admin = (await tryLogin('dono@teste.com', 'principal-123')).cookie;
  const op = (await tryLogin('maria@teste.com', 'senhaforte1')).cookie;
  const rd = (await tryLogin('joao@teste.com', 'senhaforte2')).cookie;
  const can = (cookie, method, url) => run(as(cookie, { method, originalUrl: url })).allowed;

  assert.equal(can(admin, 'GET', '/api/backup'), true);
  assert.equal(can(admin, 'POST', '/api/users'), true);

  assert.equal(can(op, 'GET', '/api/queue'), true);
  assert.equal(can(op, 'POST', '/api/approvals/x/approve'), true);
  assert.equal(can(op, 'POST', '/api/group-settings/a@g.us'), true);
  assert.equal(can(op, 'GET', '/api/config'), true, 'pode consultar');
  assert.equal(can(op, 'PUT', '/api/config'), false);
  assert.equal(can(op, 'POST', '/api/connections/instagram/settings'), false);
  assert.equal(can(op, 'GET', '/api/backup'), false);
  assert.equal(can(op, 'GET', '/api/users'), false);
  assert.equal(can(op, 'POST', '/api/users'), false, 'só o administrador cria acessos');
  assert.equal(can(op, 'POST', '/api/system/restart'), false);
  assert.equal(can(op, 'GET', '/api/webhooks/incoming'), false, 'links secretos');
  assert.equal(can(op, 'POST', '/api/account/password'), true, 'troca a própria senha');

  assert.equal(can(rd, 'GET', '/api/queue'), true);
  assert.equal(can(rd, 'POST', '/api/approvals/x/approve'), false);
  assert.equal(can(rd, 'PATCH', '/api/queue/x'), false);
  assert.equal(can(rd, 'POST', '/api/users'), false);
  assert.equal(can(rd, 'GET', '/api/backup'), false, 'leitor também não baixa chaves');
  assert.equal(can(rd, 'POST', '/api/logout'), true);
});

test('quem entra é identificado e a sessão falsificada ou antiga não vale', async () => {
  const op = (await tryLogin('maria@teste.com', 'senhaforte1')).cookie;
  assert.deepEqual(run(as(op)).user, { name: 'maria@teste.com', role: 'operador' });
  // trocar o papel dentro do cookie quebra a assinatura
  const parts = op.split('.');
  parts[3] = 'admin';
  assert.equal(run(as(parts.join('.'))).allowed, false);
  assert.equal(run(as('lixo')).allowed, false);
  assert.equal(run(fakeReq()).allowed, false, 'sem cookie');
});

test('mudar o papel ou remover a pessoa derruba a sessão dela na hora', async () => {
  const rd = (await tryLogin('joao@teste.com', 'senhaforte2')).cookie;
  assert.equal(run(as(rd)).allowed, true);
  const id = A.listUsers().find((u) => u.name === 'joao@teste.com').id;
  A.updateUser(id, { role: 'operador' });
  assert.equal(run(as(rd)).allowed, false, 'o papel do cookie não bate mais');
  const rd2 = (await tryLogin('joao@teste.com', 'senhaforte2')).cookie;
  assert.equal(run(as(rd2)).user.role, 'operador');
  A.removeUser(id);
  assert.equal(run(as(rd2)).allowed, false);
  assert.equal((await tryLogin('joao@teste.com', 'senhaforte2')).res.code, 401);
});

test('a própria pessoa troca a senha; a antiga deixa de valer', async () => {
  const { cookie } = await tryLogin('maria@teste.com', 'senhaforte1');
  assert.throws(() => A.setOwnPassword('maria@teste.com', 'errada', 'novasenha99'), /não confere/);
  assert.throws(() => A.setOwnPassword('maria@teste.com', 'senhaforte1', 'curta'), /8 caracteres/);
  assert.equal(run(as(cookie)).allowed, true);
  A.setOwnPassword('maria@teste.com', 'senhaforte1', 'novasenha99');
  assert.equal(run(as(cookie)).allowed, false, 'a sessão aberta com a senha antiga cai');
  assert.equal((await tryLogin('maria@teste.com', 'senhaforte1')).res.code, 401);
  assert.ok((await tryLogin('maria@teste.com', 'novasenha99')).cookie);
});

test('convite: o administrador cria o acesso, a pessoa escolhe a própria senha (uso único)', async () => {
  const u = A.addUser({ name: 'Ana@Email.com', role: 'operador' });
  assert.equal(u.pending, true);
  assert.ok(u.inviteToken && u.inviteToken.length > 20);
  assert.equal((await tryLogin('ana@email.com', '')).cookie, null, 'pendente: não entra com senha nenhuma');
  assert.equal((await tryLogin('ana@email.com', 'qualquer-coisa')).cookie, null);
  assert.equal(call(A.inviteInfo, 'token-falso').code, 404);
  assert.equal(call(A.inviteInfo, u.inviteToken).body.name, 'ana@email.com');
  assert.equal(call(A.acceptInvite, u.inviteToken, { password: 'curta' }).code, 400);
  const ok = call(A.acceptInvite, u.inviteToken, { password: 'minha-senha-1' });
  assert.equal(ok.body.ok, true);
  assert.match(ok.headers['Set-Cookie'], /gp_session=/);
  assert.equal(call(A.acceptInvite, u.inviteToken, { password: 'outra-senha-1' }).code, 404, 'o link vale uma vez só');
  assert.ok((await tryLogin('ana@email.com', 'minha-senha-1')).cookie);
  assert.equal(A.listUsers().find((x) => x.name === 'ana@email.com').pending, false);
});

test('redefinir senha gera novo link, derruba a senha e a sessão antigas', async () => {
  const { cookie } = await tryLogin('ana@email.com', 'minha-senha-1');
  assert.equal(run(as(cookie)).allowed, true);
  const id = A.listUsers().find((x) => x.name === 'ana@email.com').id;
  const r = A.updateUser(id, { reinvite: true });
  assert.ok(r.inviteToken);
  assert.equal((await tryLogin('ana@email.com', 'minha-senha-1')).cookie, null);
  assert.equal(run(as(cookie)).allowed, false);
  const ok = call(A.acceptInvite, r.inviteToken, { password: 'minha-senha-2' });
  const novo = decodeURIComponent(ok.headers['Set-Cookie'].match(/gp_session=([^;]*)/)[1]);
  assert.equal(run(as(novo)).allowed, true);
  assert.equal(run(as(cookie)).allowed, false, 'a sessão antiga não volta quando a senha nova é criada');
});

test('sempre sobra um administrador', () => {
  const id = A.listUsers().find((x) => x.name === 'dono@teste.com').id;
  assert.throws(() => A.removeUser(id), /pelo menos um administrador/);
  assert.throws(() => A.updateUser(id, { role: 'leitor' }), /pelo menos um administrador/);
  assert.throws(() => A.updateUser(id, { reinvite: true }), /pelo menos um administrador/);
  // com um segundo administrador, o primeiro pode sair
  const b = A.saveAdmin('segundo@teste.com', 'outra-senha-1');
  A.updateUser(id, { role: 'operador' });
  assert.equal(A.listUsers().find((x) => x.id === b.id).role, 'admin');
});

test('acesso criado pelo PowerShell com o painel já no ar vale no login', async () => {
  // o comando grava direto no banco; o painel só enxerga quando alguém tenta entrar
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = `${salt}:${crypto.scryptSync('senha-do-ps-1', salt, 32).toString('hex')}`;
  const saved = (await kvGet('auth:users')) || [];
  kvSet('auth:users', [...saved, { id: 'ps1', name: 'novo@teste.com', role: 'admin', hash, createdAt: Date.now() }]);
  await flush();
  assert.equal(A.listUsers().some((u) => u.name === 'novo@teste.com'), false, 'a memória do painel ainda não sabe');
  assert.ok((await tryLogin('novo@teste.com', 'senha-do-ps-1')).cookie);
  assert.equal(A.listUsers().some((u) => u.name === 'novo@teste.com'), true);
});

test('Basic auth: funciona, conta uma vez por pedido e entra no limite de senhas erradas', async () => {
  const basic = (password, ip) => fakeReq({ ip, headers: { authorization: `Basic ${Buffer.from(`novo@teste.com:${password}`).toString('base64')}` } });
  assert.equal(run(basic('senha-do-ps-1', '10.0.0.8')).allowed, true);
  for (let i = 0; i < 9; i++) {
    const req = basic(`errada-${i}`, '10.0.0.9');
    A.currentUser(req);
    assert.equal(run(req).allowed, false);
  }
  assert.equal(run(basic('senha-do-ps-1', '10.0.0.9')).allowed, true, '9 erros ainda não bloqueiam');
  run(basic('errada-10', '10.0.0.9'));
  assert.equal(run(basic('senha-do-ps-1', '10.0.0.9')).allowed, false, 'depois de 10 erros nem a senha certa entra');
  const res = fakeRes();
  await A.login(fakeReq({ ip: '10.0.0.9', body: { user: 'novo@teste.com', password: 'senha-do-ps-1' } }), res);
  assert.equal(res.code, 429, 'o limite é o mesmo da tela de login');
  assert.equal(run(basic('senha-do-ps-1', '10.0.0.8')).allowed, true, 'outro endereço não é afetado');
});
