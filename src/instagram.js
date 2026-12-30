// Instagram: publica ofertas no perfil profissional pela API oficial da Meta
// ("Instagram API com login do Instagram"). Conexão em Conexões → Instagram.
//
// Precisa de: um app na Meta for Developers com o produto Instagram, o App ID e o App Secret,
// e o endereço deste painel cadastrado como "URI de redirecionamento do OAuth".
// O Instagram baixa a imagem do post por um endereço público: por isso só funciona com a
// plataforma publicada na internet (no PC, use o painel só para testar a conexão).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { config } from './config.js';
import { DATA_DIR } from './paths.js';
import { kvGet, kvSet, kvDel } from './store.js';
import { emit, offerSummary } from './events.js';
import { renderTemplate, templateVars } from './format.js';
import { alertOnce } from './alerts.js';

const GRAPH = 'https://graph.instagram.com';
const API_VERSION = 'v26.0'; // a Meta desliga cada versão uns 2 anos depois de lançada (a v26 saiu em julho de 2026)
export const PUBLIC_DIR = path.join(DATA_DIR, 'public');
fs.mkdirSync(PUBLIC_DIR, { recursive: true });
// cópias para o Instagram só existem durante a publicação: as de uma execução anterior podem ir embora
for (const f of fs.readdirSync(PUBLIC_DIR)) fs.rmSync(path.join(PUBLIC_DIR, f), { force: true });

export const ig = { conn: null, last: null, publishing: 0, posts: [], profile: null };
const KEY = 'conn:instagram';
const POSTS_KEY = 'ig:posts'; // o que a plataforma publicou (controle da marca)

export const DEFAULT_CAPTION = [
  '🔥 {titulo}',
  '',
  '{{#preco_de}}De {preco_de} ❌',
  '{{/preco_de}}{{#preco_por}}💸 Por {preco_por}',
  '{{/preco_por}}{{#cupom}}🎟 Cupom: {cupom}',
  '{{/cupom}}',
  '🔗 Link da oferta no nosso grupo de promoções (link na bio)',
  '',
  '#promocao #ofertas #achadinhos #descontos #{loja_tag}',
].join('\n');

export async function initInstagram() {
  ig.conn = (await kvGet(KEY)) || null;
  ig.posts = (await kvGet(POSTS_KEY)) || [];
  ig.last = ig.posts[0] || null;
}

function save() {
  if (ig.conn) kvSet(KEY, ig.conn);
  else kvDel(KEY);
}

/** Endereço público da plataforma (o Instagram e o OAuth precisam dele). */
let seenOrigin = null;
export function rememberOrigin(origin) {
  if (origin && !/localhost|127\.0\.0\.1/.test(origin)) seenOrigin = origin;
}
export function publicUrl() {
  const railway = process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '';
  return String(process.env.PUBLIC_URL || config.platform?.publicUrl || process.env.RENDER_EXTERNAL_URL || railway || seenOrigin || '').replace(/\/+$/, '');
}

export function igStatus() {
  const c = ig.conn || {};
  return {
    connected: !!c.token,
    username: c.username || null,
    userId: c.userId || null,
    accountType: c.accountType || null,
    connectedAt: c.connectedAt || null,
    expiresAt: c.expiresAt || null,
    hasApp: !!(c.appId && c.appSecret),
    appId: c.appId || '',
    auto: !!config.instagram?.auto,
    mode: config.instagram?.mode === 'story' ? 'story' : 'feed',
    caption: config.instagram?.caption || '',
    defaultCaption: DEFAULT_CAPTION,
    publicUrl: publicUrl() || null,
    last: ig.last,
    dailyLimit: dailyLimit(),
    ...usage24h(),
  };
}

// ---- Limite diário ---------------------------------------------------------------------
// A Meta limita as publicações pela API a um número por 24 h (normalmente 100). Além disso você
// define um teto seu para a publicação automática (padrão 20), para o perfil não virar só oferta.
export const dailyLimit = () => {
  const n = Number(config.instagram?.dailyLimit);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 20;
};

/** Quantos posts a plataforma publicou nas últimas 24 h (total e só os automáticos). */
export function usage24h(now = Date.now()) {
  const since = now - 24 * 3600e3;
  const mine = ig.posts.filter((p) => p.ok && p.at >= since);
  return { posts24h: mine.length, auto24h: mine.filter((p) => p.by === 'auto').length };
}

let quotaCache = null;
/** Cota que a Meta informa (usada e total). Fica 10 min na memória; null se não conseguiu ler. */
export async function igQuota({ fresh = false } = {}) {
  if (!ig.conn?.token || !ig.conn.userId) return null;
  if (!fresh && quotaCache && Date.now() - quotaCache.at < 10 * 60e3) return quotaCache;
  try {
    const lim = await getJson(`${GRAPH}/${API_VERSION}/${ig.conn.userId}/content_publishing_limit?fields=config,quota_usage&${tokenQ()}`);
    const d = lim.data?.[0] || {};
    quotaCache = { used: d.quota_usage ?? 0, total: d.config?.quota_total ?? 100, at: Date.now() };
  } catch {
    return quotaCache; // sem a leitura nova, usa a última (ou null)
  }
  return quotaCache;
}

export const instagramAuto = () => !!(config.instagram?.auto && ig.conn?.token);

/** Guarda App ID e App Secret do app da Meta (o secret nunca volta para a página). */
export function setInstagramApp({ appId, appSecret }) {
  const id = String(appId || '').trim();
  if (!/^\d{6,30}$/.test(id)) throw new Error('O App ID do Instagram tem só números');
  ig.conn = { ...(ig.conn || {}), appId: id, appSecret: String(appSecret || '').trim() || ig.conn?.appSecret || '' };
  if (!ig.conn.appSecret) throw new Error('Cole o App Secret do Instagram');
  save();
}

export function instagramAuthUrl(redirectUri, state) {
  if (!ig.conn?.appId) throw new Error('Salve o App ID e o App Secret antes de conectar');
  const q = new URLSearchParams({
    client_id: ig.conn.appId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'instagram_business_basic,instagram_business_content_publish',
    state,
  });
  return `https://www.instagram.com/oauth/authorize?${q}`;
}

async function getJson(url, init) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20000) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error || json.error_message) {
    const msg = json.error?.message || json.error_message || json.error_description || `HTTP ${res.status}`;
    throw new Error(`Instagram: ${msg}`);
  }
  return json;
}

async function loadProfile(token) {
  const me = await getJson(`${GRAPH}/${API_VERSION}/me?fields=user_id,username,account_type&access_token=${encodeURIComponent(token)}`);
  return { userId: String(me.user_id || me.id), username: me.username, accountType: me.account_type || null };
}

/** Volta do OAuth: troca o código pelo token de longa duração (60 dias). */
export async function instagramCallback(code, redirectUri) {
  const c = ig.conn || {};
  const form = new URLSearchParams({ client_id: c.appId, client_secret: c.appSecret, grant_type: 'authorization_code', redirect_uri: redirectUri, code });
  const short = await getJson('https://api.instagram.com/oauth/access_token', { method: 'POST', body: form });
  const long = await getJson(`${GRAPH}/access_token?grant_type=ig_exchange_token&client_secret=${encodeURIComponent(c.appSecret)}&access_token=${encodeURIComponent(short.access_token)}`);
  const profile = await loadProfile(long.access_token);
  ig.conn = { ...c, token: long.access_token, expiresAt: Date.now() + (long.expires_in || 5184000) * 1000, connectedAt: Date.now(), ...profile };
  save();
  emit('connection.changed', `Instagram conectado: @${profile.username}`, { provider: 'instagram', connected: true });
  return igStatus();
}

/** Conexão por token colado (gerado no painel da Meta), sem passar pelo OAuth. */
export async function setInstagramToken(token) {
  const t = String(token || '').trim();
  if (t.length < 20) throw new Error('Token inválido');
  const profile = await loadProfile(t);
  ig.conn = { ...(ig.conn || {}), token: t, connectedAt: Date.now(), expiresAt: Date.now() + 60 * 86400e3, ...profile };
  save();
  emit('connection.changed', `Instagram conectado: @${profile.username}`, { provider: 'instagram', connected: true });
  return igStatus();
}

export function disconnectInstagram() {
  if (!ig.conn) return;
  const { appId, appSecret } = ig.conn;
  ig.conn = appId ? { appId, appSecret } : null;
  save();
  emit('connection.changed', 'Instagram desconectado', { provider: 'instagram', connected: false }, 'warn');
}

/** O token vale 60 dias: renova sozinho quando faltar menos de 10. */
export async function refreshInstagramToken() {
  const c = ig.conn;
  if (!c?.token || !c.expiresAt || c.expiresAt - Date.now() > 10 * 86400e3) return;
  try {
    const r = await getJson(`${GRAPH}/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(c.token)}`);
    Object.assign(c, { token: r.access_token, expiresAt: Date.now() + (r.expires_in || 5184000) * 1000 });
    save();
    console.log('[instagram] token renovado');
  } catch (err) {
    console.error('[instagram] não renovou o token:', err.message);
  }
}

// ---- Imagem pública ---------------------------------------------------------------------
/** Copia a imagem do post (card, foto ou endereço) para a pasta pública, em JPEG 1080. */
export async function stageInstagramImage(image) {
  if (!image) throw new Error('Oferta sem imagem');
  let buf;
  if (Buffer.isBuffer(image)) {
    buf = image;
  } else if (/^https?:\/\//.test(image)) {
    const res = await fetch(image, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`Imagem: HTTP ${res.status}`);
    buf = Buffer.from(await res.arrayBuffer());
  } else {
    buf = fs.readFileSync(image);
  }
  const name = `${crypto.randomBytes(16).toString('hex')}.jpg`;
  const file = path.join(PUBLIC_DIR, name);
  await sharp(buf).resize(1080, 1080, { fit: 'contain', background: '#ffffff' }).flatten({ background: '#ffffff' }).jpeg({ quality: 90 }).toFile(file);
  setTimeout(() => fs.rm(file, { force: true }, () => {}), 30 * 60e3).unref(); // some logo após publicar; isto é a garantia
  return { file, name };
}

export function captionFor(offer) {
  const template = String(config.instagram?.caption || '').trim() || DEFAULT_CAPTION;
  const vars = { ...templateVars(offer), loja_tag: String(offer.store || 'ofertas').toLowerCase().replace(/[^a-z0-9]/g, '') };
  return renderTemplate(template, vars, config.message?.blocks).slice(0, 2200);
}

/** Publica uma oferta. `staged` = imagem já na pasta pública ({ name }). */
export async function publishToInstagram(offer, staged, { mode = config.instagram?.mode, caption = '', by = 'auto' } = {}) {
  const c = ig.conn;
  if (!c?.token) throw new Error('Instagram não está conectado');
  const base = publicUrl();
  if (!base || !/^https:\/\//.test(base)) throw new Error('O Instagram precisa baixar a imagem por um endereço público https. Publique a plataforma (ou defina PUBLIC_URL)');
  const imageUrl = `${base}/p/${staged.name}`;
  const story = mode === 'story';
  const params = new URLSearchParams({ image_url: imageUrl, access_token: c.token });
  if (story) params.set('media_type', 'STORIES');
  const text = story ? '' : String(caption || '').trim().slice(0, 2200) || captionFor(offer);
  if (!story) params.set('caption', text);
  const q = await igQuota().catch(() => null);
  if (q && q.used >= q.total) throw new Error(`Limite da Meta atingido (${q.used} de ${q.total} posts em 24 h). Espere a janela renovar.`);
  ig.publishing++;
  try {
    const container = await getJson(`${GRAPH}/${API_VERSION}/${c.userId}/media`, { method: 'POST', body: params });
    // espera o Instagram processar a imagem (normalmente é na hora)
    for (let i = 0; i < 10; i++) {
      const st = await getJson(`${GRAPH}/${API_VERSION}/${container.id}?fields=status_code&access_token=${encodeURIComponent(c.token)}`);
      if (st.status_code === 'FINISHED') break;
      if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') throw new Error(`Instagram recusou a imagem (${st.status_code})`);
      await new Promise((r) => setTimeout(r, 3000));
    }
    const pub = await getJson(`${GRAPH}/${API_VERSION}/${c.userId}/media_publish`, { method: 'POST', body: new URLSearchParams({ creation_id: container.id, access_token: c.token }) });
    const info = await getJson(`${GRAPH}/${API_VERSION}/${pub.id}?fields=permalink,timestamp&access_token=${encodeURIComponent(c.token)}`).catch(() => ({}));
    ig.last = { ok: true, at: Date.now(), title: offer.title, mediaId: pub.id, mode: story ? 'story' : 'feed', permalink: info.permalink || null };
    logPost({ ...ig.last, offerId: offer.id, store: offer.store, price: offer.price ?? null, caption: text, by, account: c.username });
    emit('instagram.posted', `Publicado no Instagram (${story ? 'story' : 'feed'}): ${String(offer.title).slice(0, 60)}`, { ...offerSummary(offer), mediaId: pub.id, mode: ig.last.mode, permalink: ig.last.permalink, caption: text, by });
    return ig.last;
  } catch (err) {
    ig.last = { ok: false, at: Date.now(), title: offer.title, error: err.message, mode: story ? 'story' : 'feed' };
    logPost({ ...ig.last, offerId: offer.id, store: offer.store, caption: text, by, account: c.username });
    emit('instagram.failed', `Instagram: ${err.message}`, { ...offerSummary(offer), error: err.message }, 'error');
    throw err;
  } finally {
    ig.publishing--;
    fs.rm(staged.file || path.join(PUBLIC_DIR, staged.name), { force: true }, () => {});
  }
}

/** Depois do post no WhatsApp: publica também no Instagram, sem travar a fila. */
export function autoPublishInstagram(offer, staged) {
  const limit = dailyLimit();
  const { auto24h } = usage24h();
  if (limit > 0 && auto24h >= limit) {
    if (staged?.file) fs.rm(staged.file, { force: true }, () => {});
    emit('instagram.skipped', `Instagram: limite de ${limit} posts automáticos em 24 h atingido. "${String(offer.title).slice(0, 50)}" não foi publicado lá.`, { ...offerSummary(offer), limit, auto24h }, 'warn');
    alertOnce('ig-limite', `ℹ️ O Instagram atingiu o seu limite de ${limit} posts automáticos em 24 h. As próximas ofertas só saem no WhatsApp até a janela renovar. Para mudar: Conexões → Instagram.`, { everyMs: 6 * 3600e3, level: 'info' });
    return;
  }
  if (limit > 0 && auto24h + 1 >= Math.ceil(limit * 0.8)) alertOnce('ig-perto', `ℹ️ O Instagram está perto do limite diário (${auto24h + 1} de ${limit} posts automáticos em 24 h).`, { everyMs: 12 * 3600e3, level: 'info' });
  publishToInstagram(offer, staged).catch((err) => console.error('[instagram]', err.message));
}

// ---- Controle da marca: registro, perfil, posts e diagnóstico ------------------------------------

function logPost(entry) {
  ig.posts = [entry, ...ig.posts].slice(0, 300);
  kvSet(POSTS_KEY, ig.posts);
}
export const igPosts = () => ig.posts;

const tokenQ = () => `access_token=${encodeURIComponent(ig.conn?.token || '')}`;

/** Perfil com números (guardado por 5 min para não gastar o limite da API). */
export async function igProfile({ fresh = false } = {}) {
  if (!ig.conn?.token) return null;
  if (!fresh && ig.profile && Date.now() - ig.profile.fetchedAt < 5 * 60e3) return ig.profile;
  const p = await getJson(`${GRAPH}/${API_VERSION}/me?fields=user_id,username,name,account_type,profile_picture_url,followers_count,follows_count,media_count&${tokenQ()}`);
  ig.profile = { ...p, fetchedAt: Date.now() };
  return ig.profile;
}

/** Últimos posts do perfil (feito pela plataforma ou não), com curtidas e comentários. */
export async function igMedia(limit = 24) {
  if (!ig.conn?.token) return [];
  const r = await getJson(`${GRAPH}/${API_VERSION}/me/media?fields=id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count&limit=${Math.min(50, limit)}&${tokenQ()}`);
  const mine = new Set(ig.posts.filter((p) => p.mediaId).map((p) => String(p.mediaId)));
  return (r.data || []).map((m) => ({ ...m, byPlatform: mine.has(String(m.id)) }));
}

/**
 * Confere passo a passo tudo o que a Meta exige para publicar. Cada item: { id, ok, title, detail, fix }.
 * ok: true (certo), false (impede publicar) ou null (aviso / não deu para conferir).
 */
export async function igDiagnose({ redirectUri = '' } = {}) {
  const out = [];
  const add = (id, ok, title, detail = '', fix = '') => out.push({ id, ok, title, detail, fix });
  const c = ig.conn || {};

  add('app', !!(c.appId && c.appSecret), 'App da Meta salvo', c.appId ? `App ID ${c.appId}` : 'Ainda não salvo', 'Em developers.facebook.com → seu app → Instagram → Configuração da API com login do Instagram, copie o ID e a chave secreta do app do Instagram (não são os do Facebook).');
  add('redirect', redirectUri ? null : false, 'URI de redirecionamento cadastrada na Meta', redirectUri || '—', 'Em "Configurar login comercial do Instagram", cole exatamente este endereço em "URIs de redirecionamento do OAuth" e salve. Se o endereço do painel mudar, cadastre o novo.');

  const base = publicUrl();
  add('public', /^https:\/\//.test(base) ? true : false, 'Endereço público com https', base || 'Não definido', 'O Instagram baixa a imagem do post deste endereço. Publique a plataforma e preencha Configurações → Plataforma → Endereço público (ou a variável PUBLIC_URL).');
  if (/^https:\/\//.test(base)) {
    // o próprio servidor tenta baixar uma imagem de teste pelo endereço público
    let staged = null;
    try {
      const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#b9773a' } }).png().toBuffer();
      staged = await stageInstagramImage(png);
      const r = await fetch(`${base}/p/${staged.name}`, { signal: AbortSignal.timeout(12000) });
      const type = r.headers.get('content-type') || '';
      add('reach', r.ok && type.startsWith('image/'), 'Imagens abrem pelo endereço público', r.ok ? `${base}/p/… respondeu ${r.status} (${type})` : `Respondeu ${r.status}`, 'Confira se o endereço público aponta para esta plataforma e se /p/ não está bloqueado por senha ou proxy.');
    } catch (err) {
      add('reach', false, 'Imagens abrem pelo endereço público', err.message, 'O endereço não respondeu. Confira o domínio e o https.');
    } finally {
      if (staged) fs.rm(staged.file, { force: true }, () => {});
    }
  }

  if (!c.token) {
    add('token', false, 'Conta do Instagram conectada', 'Sem token', 'Clique em "Conectar com o Instagram". No modo de desenvolvimento do app, a conta precisa estar em Funções do app → Testadores do Instagram e aceitar o convite em instagram.com → Configurações → Apps e sites.');
    return out;
  }
  try {
    const p = await igProfile({ fresh: true });
    add('token', true, 'Token válido', `@${p.username}`);
    const t = p.account_type;
    add('type', t === 'BUSINESS' || t === 'MEDIA_CREATOR', 'Conta profissional (Empresa ou Criador)', t || 'desconhecido', 'No app do Instagram: Configurações → Tipo de conta e ferramentas → Mudar para conta profissional. Conta pessoal não publica pela API.');
  } catch (err) {
    add('token', false, 'Token válido', err.message, 'O token venceu ou foi revogado. Conecte de novo.');
    return out;
  }
  const days = c.expiresAt ? Math.round((c.expiresAt - Date.now()) / 86400e3) : null;
  add('expiry', days == null ? null : days > 10 ? true : days > 0 ? null : false, 'Validade do token', days == null ? 'desconhecida' : `vence em ${days} dias (renova sozinho quando faltar 10)`, 'Se vencer, é só conectar de novo.');
  try {
    const lim = await getJson(`${GRAPH}/${API_VERSION}/${c.userId}/content_publishing_limit?fields=config,quota_usage&${tokenQ()}`);
    const d = lim.data?.[0] || {};
    const total = d.config?.quota_total ?? 100;
    const used = d.quota_usage ?? 0;
    add('quota', used < total, 'Limite de publicações (24 h)', `${used} de ${total} usados`, 'A Meta permite um número fixo de posts por 24 h. Espere a janela renovar.');
  } catch (err) {
    add('quota', null, 'Limite de publicações (24 h)', err.message, 'A permissão instagram_business_content_publish pode não ter sido concedida. Conecte de novo e aceite todas as permissões.');
  }
  return out;
}
