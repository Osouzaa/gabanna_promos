// Conexões com as lojas e redes: um lugar só para ver e mudar cada integração.
//   Mercado Livre → login oficial (OAuth) + gerador de links do portal de afiliados
//   Shopee        → API de afiliados (App ID + Secret)
//   Amazon        → tag de associado
//   Magalu        → loja Parceiro Magalu
//   Instagram     → API oficial da Meta (src/instagram.js)
import crypto from 'node:crypto';
import { config } from './config.js';
import { kvGet, kvSet, kvDel } from './store.js';
import { emit } from './events.js';
import { wa } from './whatsapp.js';
import { geradorStatus } from './sources/mlgerador.js';
import { ml } from './sources/mercadolivre.js';
import { magaluStoreId, toMagaluLink } from './sources/manual.js';
import { igStatus } from './instagram.js';

export const mlAuth = { conn: null };

export async function initConnections() {
  mlAuth.conn = (await kvGet('conn:ml')) || null;
}

// ---- OAuth: "state" de uso único, contra pedidos forjados ---------------------------------
const states = new Map();
export function newState(provider) {
  const s = crypto.randomBytes(18).toString('base64url');
  states.set(s, { provider, at: Date.now() });
  for (const [k, v] of states) if (Date.now() - v.at > 15 * 60e3) states.delete(k);
  return s;
}
export function consumeState(s, provider) {
  const v = states.get(s);
  states.delete(s);
  return !!v && v.provider === provider && Date.now() - v.at < 15 * 60e3;
}

// ---- Mercado Livre (OAuth) --------------------------------------------------------------
const ML_AUTH = 'https://auth.mercadolivre.com.br/authorization';
const ML_API = 'https://api.mercadolibre.com';

export function setMlApp({ clientId, clientSecret }) {
  const id = String(clientId || '').trim();
  if (!/^\d{6,30}$/.test(id)) throw new Error('O Client ID (App ID) do Mercado Livre tem só números');
  const secret = String(clientSecret || '').trim() || mlAuth.conn?.clientSecret || '';
  if (!secret) throw new Error('Cole o Client Secret do app do Mercado Livre');
  mlAuth.conn = { ...(mlAuth.conn || {}), clientId: id, clientSecret: secret };
  kvSet('conn:ml', mlAuth.conn);
}

export function mlAuthUrl(redirectUri, state) {
  if (!mlAuth.conn?.clientId) throw new Error('Salve o Client ID e o Client Secret antes de conectar');
  return `${ML_AUTH}?${new URLSearchParams({ response_type: 'code', client_id: mlAuth.conn.clientId, redirect_uri: redirectUri, state })}`;
}

async function mlToken(params) {
  const res = await fetch(`${ML_API}/oauth/token`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(20000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) throw new Error(`Mercado Livre: ${json.message || json.error_description || json.error || `HTTP ${res.status}`}`);
  return json;
}

export async function mlCallback(code, redirectUri) {
  const c = mlAuth.conn || {};
  const t = await mlToken({ grant_type: 'authorization_code', client_id: c.clientId, client_secret: c.clientSecret, code, redirect_uri: redirectUri });
  let nickname = null;
  try {
    const me = await (await fetch(`${ML_API}/users/me`, { headers: { authorization: `Bearer ${t.access_token}` }, signal: AbortSignal.timeout(15000) })).json();
    nickname = me.nickname || null;
  } catch {}
  mlAuth.conn = { ...c, token: t.access_token, refresh: t.refresh_token, userId: t.user_id, nickname, expiresAt: Date.now() + (t.expires_in || 21600) * 1000, connectedAt: Date.now() };
  kvSet('conn:ml', mlAuth.conn);
  emit('connection.changed', `Mercado Livre conectado: ${nickname || t.user_id}`, { provider: 'mercadolivre', connected: true });
}

/** O token do ML vale 6 h: renova com o refresh token. */
export async function refreshMlToken() {
  const c = mlAuth.conn;
  if (!c?.refresh || (c.expiresAt && c.expiresAt - Date.now() > 30 * 60e3)) return;
  try {
    const t = await mlToken({ grant_type: 'refresh_token', client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refresh });
    Object.assign(c, { token: t.access_token, refresh: t.refresh_token || c.refresh, expiresAt: Date.now() + (t.expires_in || 21600) * 1000 });
    kvSet('conn:ml', c);
  } catch (err) {
    console.error('[ml] não renovou o login:', err.message);
    c.error = err.message;
  }
}

export function disconnectMl() {
  const c = mlAuth.conn;
  mlAuth.conn = c?.clientId ? { clientId: c.clientId, clientSecret: c.clientSecret } : null;
  if (mlAuth.conn) kvSet('conn:ml', mlAuth.conn);
  else kvDel('conn:ml');
  emit('connection.changed', 'Mercado Livre desconectado', { provider: 'mercadolivre', connected: false }, 'warn');
}

// ---- Visão geral ------------------------------------------------------------------------
/** Estado de todas as conexões (sem nenhum segredo). health: ok · warn · off */
export function connectionsView() {
  const g = geradorStatus();
  const mc = mlAuth.conn || {};
  const s = config.shopee;
  const igs = igStatus();
  const magalu = magaluStoreId();
  return {
    whatsapp: {
      health: wa.status === 'conectado' ? 'ok' : wa.status === 'desconectado' ? 'off' : 'warn',
      status: wa.status,
      account: wa.me ? String(wa.me).split(':')[0].split('@')[0] : null,
      qr: wa.qr,
      groups: config.posting.groups.length,
      sources: config.clone.sourceGroups.length,
    },
    mercadolivre: {
      health: g.configured && g.ok !== false ? 'ok' : g.configured || ml.params || mc.token ? 'warn' : 'off',
      oauth: { connected: !!mc.token, nickname: mc.nickname || null, hasApp: !!mc.clientId, clientId: mc.clientId || '', expiresAt: mc.expiresAt || null, error: mc.error || null },
      gerador: { configured: g.configured, ok: g.ok, account: g.account || null, tag: g.tag, error: g.error, generated: g.generated, fallbacks: g.fallbacks, lastAt: g.lastAt },
      accountTag: config.mercadolivre.accountTag || '',
      fallbackLink: { ok: !!ml.params, error: ml.error, myLink: config.mercadolivre.myLink || '' },
    },
    shopee: {
      health: s.appId && s.secret ? (s.enabled ? 'ok' : 'warn') : 'off',
      appId: s.appId || '',
      hasSecret: !!s.secret,
      searching: !!s.enabled,
      keywords: s.keywords || [],
    },
    amazon: { health: config.amazon.tag ? 'ok' : 'off', tag: config.amazon.tag || '' },
    magalu: {
      health: magalu ? 'ok' : 'off',
      store: magalu,
      sample: magalu ? toMagaluLink('https://www.magazineluiza.com.br/smartphone-exemplo/p/237184900/te/galx/') : null,
    },
    instagram: { ...igs, health: igs.connected ? (igs.expiresAt && igs.expiresAt < Date.now() ? 'warn' : 'ok') : 'off' },
  };
}

export function setMagalu(store) {
  const id = magaluStoreId(store);
  if (store && !id) throw new Error('Nome da loja inválido');
  config.magalu = { ...(config.magalu || {}), store: id };
  emit('connection.changed', id ? `Magalu conectada: ${id}` : 'Magalu desconectada', { provider: 'magalu', connected: !!id });
  return id;
}
