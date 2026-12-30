// Acesso ao painel: cada pessoa tem o seu e-mail, a sua senha e o seu papel (administrador,
// operador ou leitor). Não existe senha padrão nem senha única do painel.
//   - O primeiro administrador é criado no PowerShell (npm run admin, veja scripts/admin.js).
//   - Só administradores criam os outros acessos: cada convite vira um link de uso único, e a
//     pessoa escolhe a própria senha por ele. Ninguém além dela conhece a senha.
// Tudo fica no banco (chave auth:users); a senha só existe como hash scrypt. A sessão é um cookie
// assinado (30 dias) e vale só enquanto a pessoa existir com o mesmo papel e a mesma senha.
import crypto from 'node:crypto';
import { kvGet, kvSet, kvDel } from './store.js';

const COOKIE = 'gp_session';
const MAX_AGE = 30 * 86400e3;
const INVITE_MS = 7 * 86400e3;
const auth = { secret: null, users: [] };
export const ROLES = { admin: 'Administrador', operador: 'Operador', leitor: 'Leitor' };

export async function initAuth() {
  auth.users = (await kvGet('auth:users')) || [];
  auth.secret = process.env.SESSION_SECRET || (await kvGet('auth:secret'));
  if (!auth.secret) {
    auth.secret = crypto.randomBytes(32).toString('hex');
    kvSet('auth:secret', auth.secret);
  }
  // restos do modelo antigo (uma senha só para o painel): não valem mais
  kvDel('auth:password');
  kvDel('auth:email');
}

/** Relê as pessoas do banco: pega o que o comando `npm run admin` gravou com o painel já no ar. */
export async function refreshAuth() {
  const saved = await kvGet('auth:users');
  if (Array.isArray(saved)) auth.users = saved;
}

const saveUsers = () => kvSet('auth:users', auth.users);
const isAdminUser = (u) => u.role === 'admin' && !!u.hash;
export const hasAdmin = () => auth.users.some(isAdminUser);

// ---- Senhas ----------------------------------------------------------------------------
const scrypt = (password, salt) => crypto.scryptSync(String(password), salt, 32).toString('hex');
const FAKE_HASH = `${'0'.repeat(32)}:${'0'.repeat(64)}`;

function verifyHash(password, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  return crypto.timingSafeEqual(Buffer.from(scrypt(password, salt), 'hex'), Buffer.from(hash, 'hex'));
}

function newHash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${scrypt(password, salt)}`;
}

const checkNewPassword = (password) => {
  if (String(password || '').length < 8) throw new Error('A senha precisa ter pelo menos 8 caracteres');
};

// ---- Sessão ----------------------------------------------------------------------------
// a assinatura inclui o hash da senha: trocar ou redefinir a senha derruba todas as sessões antigas
const sig = (payload, user) => crypto.createHmac('sha256', auth.secret).update(`${payload}.${user.hash}`).digest('base64url');

// validade.aleatório.nome.papel.assinatura
function makeSession(user) {
  const payload = `${Date.now() + MAX_AGE}.${crypto.randomBytes(8).toString('hex')}.${Buffer.from(user.name).toString('base64url')}.${user.role}`;
  return `${payload}.${sig(payload, user)}`;
}

/** Devolve { name, role } da sessão, ou null se não vale (assinatura, validade, pessoa removida, senha ou papel mudado). */
function sessionUser(value) {
  const parts = String(value || '').split('.');
  if (parts.length !== 5) return null;
  const payload = parts.slice(0, -1).join('.');
  const name = Buffer.from(parts[2], 'base64url').toString();
  const u = auth.users.find((x) => x.name === name);
  if (!u || !u.hash) return null;
  const want = Buffer.from(sig(payload, u));
  const got = Buffer.from(parts[4]);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got) || Number(parts[0]) <= Date.now()) return null;
  return u.role === parts[3] ? { name, role: u.role } : null;
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function setCookie(req, res, value, maxAge) {
  const secure = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAge / 1000)}${secure}`);
}

// Senhas erradas: no máximo 10 a cada 15 min por endereço, somando a tela de login e o Basic auth.
const attempts = new Map();
const TRY_MS = 15 * 60e3;
const clientIp = (req) => req.ip || req.socket?.remoteAddress;

function tooManyTries(ip) {
  const a = attempts.get(ip);
  if (a && Date.now() - a.at > TRY_MS) attempts.delete(ip);
  return (attempts.get(ip)?.n || 0) >= 10;
}

function countTry(ip) {
  const a = attempts.get(ip) || { n: 0, at: Date.now() };
  a.n++;
  attempts.set(ip, a);
}

/** Basic auth (scripts e monitores): "e-mail:senha" de uma pessoa do painel. Confere uma vez por pedido. */
function basicUser(req) {
  if (req.basicUser === undefined) req.basicUser = checkBasic(req);
  return req.basicUser;
}

function checkBasic(req) {
  const [scheme, b64] = String(req.headers.authorization || '').split(' ');
  if (scheme !== 'Basic' || !b64) return null;
  const raw = Buffer.from(b64, 'base64').toString();
  const i = raw.indexOf(':');
  if (i < 0) return null;
  const ip = clientIp(req);
  if (tooManyTries(ip)) return null;
  const u = auth.users.find((x) => x.name === raw.slice(0, i).trim().toLowerCase());
  if (verifyHash(raw.slice(i + 1), u?.hash || FAKE_HASH) && u?.hash) return { name: u.name, role: u.role };
  countTry(ip);
  return null;
}

/** Quem é: { name, role } ou null. Sem login válido, ninguém entra (nem no próprio PC). */
export const currentUser = (req) => sessionUser(readCookie(req, COOKIE)) || basicUser(req);
export const isAuthenticated = (req) => !!currentUser(req);

export function requireAuth(req, res, next) {
  const user = currentUser(req);
  if (user) {
    req.user = user;
    return next();
  }
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Faça login de novo', login: true });
  res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
}

export async function login(req, res) {
  const ip = clientIp(req);
  if (tooManyTries(ip)) return res.status(429).json({ error: 'Muitas tentativas. Espere 15 minutos.' });
  const name = String(req.body?.user || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  // sem a pessoa, confere contra um hash falso: o tempo de resposta não revela se o e-mail existe
  const find = () => {
    const u = auth.users.find((x) => x.name === name);
    return verifyHash(password, u?.hash || FAKE_HASH) && u?.hash ? u : null;
  };
  let user = find();
  if (!user) {
    countTry(ip); // conta antes de esperar o banco: tentativas ao mesmo tempo também entram no limite
    await refreshAuth(); // pode ter sido criada ou ter trocado a senha pelo PowerShell com o painel no ar
    user = find();
  }
  if (!user) {
    req.loginUser = name || '(vazio)';
    return res.status(401).json({ error: 'E-mail ou senha incorretos' });
  }
  attempts.delete(ip);
  req.loginUser = user.name;
  setCookie(req, res, makeSession(user), MAX_AGE);
  res.json({ ok: true, user: { name: user.name, role: user.role } });
}

export function logout(req, res) {
  setCookie(req, res, '', 0);
  res.json({ ok: true });
}

// ---- Equipe ----------------------------------------------------------------------------
// nome de acesso: um e-mail (o normal) ou um nome simples
const NAME_RE = /^[a-z0-9][a-z0-9._+-]{1,40}(@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,})?$/;
const tokenHash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const publicUser = (u) => ({ id: u.id, name: u.name, role: u.role, createdAt: u.createdAt, pending: !u.hash });
const checkRole = (role) => {
  if (!ROLES[role]) throw new Error('Papel inválido: use administrador, operador ou leitor');
};

/** Cria um convite de uso único: a pessoa abre o link e escolhe a própria senha. O token só existe aqui. */
function invite(u) {
  const token = crypto.randomBytes(24).toString('base64url');
  u.invite = { h: tokenHash(token), exp: Date.now() + INVITE_MS };
  return token;
}

/** Garante que sobra pelo menos um administrador com senha depois de mudar ou tirar `u`. */
function keepAnAdmin(u) {
  if (isAdminUser(u) && !auth.users.some((x) => x !== u && isAdminUser(x))) throw new Error('Precisa existir pelo menos um administrador');
}

export const listUsers = () => auth.users.map(publicUser);

/** Sem senha: cria o convite (é o que o painel faz). Com senha: já nasce ativo (uso interno e testes). */
export function addUser({ name, password, role }) {
  const n = String(name || '').trim().toLowerCase();
  if (!NAME_RE.test(n)) throw new Error('Nome de acesso inválido: digite um e-mail (ou use letras minúsculas, números, ponto, hífen ou sublinhado)');
  if (auth.users.some((u) => u.name === n)) throw new Error('Já existe alguém com esse e-mail');
  if (password) checkNewPassword(password);
  checkRole(role);
  if (auth.users.length >= 20) throw new Error('Limite de 20 pessoas');
  const u = { id: crypto.randomBytes(6).toString('hex'), name: n, role, hash: password ? newHash(password) : null, createdAt: Date.now() };
  const token = password ? null : invite(u);
  auth.users.push(u);
  saveUsers();
  return { ...publicUser(u), inviteToken: token };
}

/**
 * Hospedagem sem terminal: enquanto não existe administrador, devolve um link de uso único para ele
 * criar a própria senha (ADMIN_INVITE = e-mail ou nome). Cada chamada invalida o link anterior.
 */
export function firstAdminInvite(name) {
  if (!name || hasAdmin()) return null;
  const u = auth.users.find((x) => x.name === String(name).trim().toLowerCase());
  if (!u) return addUser({ name, role: 'admin' }).inviteToken;
  u.role = 'admin';
  u.hash = null;
  const token = invite(u);
  saveUsers();
  return token;
}

/** Cria o administrador (ou troca a senha e põe de volta como administrador, se o e-mail já existe). Usado por `npm run admin`. */
export function saveAdmin(email, password) {
  const n = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(n)) throw new Error('Digite um e-mail válido');
  checkNewPassword(password);
  let u = auth.users.find((x) => x.name === n);
  if (u) Object.assign(u, { role: 'admin', hash: newHash(password) });
  else auth.users.push((u = { id: crypto.randomBytes(6).toString('hex'), name: n, role: 'admin', hash: newHash(password), createdAt: Date.now() }));
  delete u.invite;
  saveUsers();
  return publicUser(u);
}

export function updateUser(id, { role, reinvite }) {
  const u = auth.users.find((x) => x.id === id);
  if (!u) throw new Error('Pessoa não encontrada');
  if (role !== undefined && role !== u.role) {
    checkRole(role);
    keepAnAdmin(u);
    u.role = role;
  }
  let token = null;
  if (reinvite) {
    keepAnAdmin(u);
    // esquece a senha antiga: a pessoa só volta a entrar depois de criar outra pelo link
    u.hash = null;
    token = invite(u);
  }
  saveUsers();
  return { ...publicUser(u), inviteToken: token };
}

export function removeUser(id) {
  const i = auth.users.findIndex((x) => x.id === id);
  if (i < 0) throw new Error('Pessoa não encontrada');
  keepAnAdmin(auth.users[i]);
  const [u] = auth.users.splice(i, 1);
  saveUsers();
  return publicUser(u);
}

/** A própria pessoa troca a senha. */
export function setOwnPassword(name, current, next) {
  const u = auth.users.find((x) => x.name === name);
  if (!u) throw new Error('Pessoa não encontrada');
  if (!verifyHash(String(current || ''), u.hash)) throw new Error('A senha atual não confere');
  checkNewPassword(next);
  u.hash = newHash(next);
  saveUsers();
}

// ---- Convite ---------------------------------------------------------------------------
const findInvite = (token) => {
  const h = tokenHash(token);
  return auth.users.find((u) => u.invite && u.invite.h === h && u.invite.exp > Date.now()) || null;
};
const BAD_LINK = 'Este link não vale mais. Peça um novo ao administrador.';

/** Confere o link de convite (GET): devolve o e-mail para a tela mostrar. */
export function inviteInfo(req, res) {
  const u = findInvite(req.params.token);
  if (!u) return res.status(404).json({ error: BAD_LINK });
  res.json({ name: u.name });
}

/** A pessoa escolhe a própria senha pelo link (POST) e já entra. Uso único. */
export function acceptInvite(req, res) {
  const u = findInvite(req.params.token);
  if (!u) return res.status(404).json({ error: BAD_LINK });
  try {
    checkNewPassword(req.body?.password);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  u.hash = newHash(req.body.password);
  delete u.invite;
  saveUsers();
  req.loginUser = u.name;
  setCookie(req, res, makeSession(u), MAX_AGE);
  res.json({ ok: true });
}

// ---- Permissões ------------------------------------------------------------------------
// leitor: só consulta · operador: cuida da fila, aprovações, grupos e mensagens; não mexe em
// conexões, webhooks, senhas, equipe, backup nem na plataforma · administrador: tudo.
// só o administrador vê ou mexe (têm chaves e links secretos)
const ADMIN_ONLY = /^\/api\/(backup|users|system|webhooks)(\/|$)/;
// o operador pode consultar, mas não alterar
const OPERATOR_NO_WRITE = /^\/api\/(config|connections|account|stores|ml-link|ml-gerador|whatsapp|remote|alerts|clicks|settings\/(platform|alerts)|radar\/settings)(\/|$)/;
const SELF = /^\/api\/(logout|account\/password)$/;

export function authorize(req, res, next) {
  const role = req.user?.role;
  if (!role) return res.status(401).json({ error: 'Faça login de novo', login: true });
  // o caminho que o Express usou para achar a rota, sem diferenciar maiúsculas (/API/Backup = /api/backup)
  const p = `${req.baseUrl || ''}${req.path}`.toLowerCase();
  if (role === 'admin' || SELF.test(p)) return next();
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (ADMIN_ONLY.test(p)) return res.status(403).json({ error: 'Isso é só para o administrador' });
  if (role === 'leitor' && write) return res.status(403).json({ error: 'Seu acesso é só de leitura' });
  if (role === 'operador' && write && OPERATOR_NO_WRITE.test(p)) return res.status(403).json({ error: 'Isso é só para o administrador' });
  next();
}

/** Páginas só do administrador (fora de /api): conectar a conta de uma loja ou do Instagram. */
export function adminPage(req, res, next) {
  if (req.user?.role === 'admin') return next();
  res.redirect(`/painel#/conexoes?erro=${encodeURIComponent('Isso é só para o administrador')}`);
}
