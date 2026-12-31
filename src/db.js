// Dados do robô: fila, aprovação, barradas, histórico, cupons e contadores.
// Tudo fica em memória (as funções são síncronas e rápidas) e cada mudança é gravada no
// banco de dados em segundo plano (src/store.js).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './paths.js';
import { config } from './config.js';
import { kvGet, kvSet, saveOffer, loadOffers, countOffers, saveFile, deleteFile, loadFile, listFiles, isReady } from './store.js';
import { emit, offerSummary } from './events.js';

const LEGACY_FILE = path.join(DATA_DIR, 'db.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

// blocked = ofertas que não entraram na fila (filtro ou produto que não confere), para revisar
const db = { queue: [], history: [], seen: {}, coupons: {}, blocked: [], stats: { blockedByDay: {}, expiredByDay: {}, rejectedByDay: {} } };

/** Ao ligar: carrega do banco (ou migra o antigo data/db.json para o banco). */
export async function initDb() {
  if ((await countOffers()) === 0 && !(await kvGet('db:seen')) && fs.existsSync(LEGACY_FILE)) {
    const old = JSON.parse(fs.readFileSync(LEGACY_FILE, 'utf8'));
    Object.assign(db, { queue: old.queue || [], history: old.history || [], blocked: old.blocked || [], seen: old.seen || {}, coupons: old.coupons || {} });
    Object.assign(db.stats, old.stats || {});
    for (const q of db.queue) track(q);
    for (const b of db.blocked) saveOffer(b, 'blocked');
    for (const h of db.history) saveOffer(h, historyStatus(h));
    save();
    console.log(`[banco] data/db.json migrado: ${db.queue.length} na fila, ${db.history.length} no histórico`);
    return;
  }
  db.queue = (await loadOffers(['queued', 'pending'])).map(clean).sort((a, b) => a.createdAt - b.createdAt);
  db.blocked = (await loadOffers(['blocked'], 100)).map(clean);
  db.history = (await loadOffers(['posted', 'failed', 'rejected'], 3000)).map(clean);
  db.seen = (await kvGet('db:seen')) || {};
  db.coupons = (await kvGet('db:coupons')) || {};
  Object.assign(db.stats, (await kvGet('db:stats')) || {});
  // fotos das ofertas: o disco da hospedagem é apagado a cada deploy, o banco tem a cópia
  for (const o of [...db.queue, ...db.blocked]) {
    if (!o.imagePath || fs.existsSync(o.imagePath)) continue;
    const local = path.join(DATA_DIR, 'media', path.basename(o.imagePath));
    const buf = await loadFile(`media/${path.basename(o.imagePath)}`);
    if (buf) {
      fs.mkdirSync(path.dirname(local), { recursive: true });
      fs.writeFileSync(local, buf);
      o.imagePath = local;
    } else {
      o.imagePath = null;
    }
  }
}

const clean = ({ status, ...o }) => o;
const historyStatus = (h) => (h.result === 'ok' ? 'posted' : h.result === 'rejeitado' ? 'rejected' : 'failed');
const queueStatus = (q) => (q.approval === 'pending' ? 'pending' : 'queued');
const track = (q) => saveOffer(q, queueStatus(q));

/** Grava os contadores (as ofertas são gravadas uma a uma, quando mudam). */
export function save() {
  if (!isReady()) return;
  kvSet('db:seen', db.seen);
  kvSet('db:coupons', db.coupons);
  kvSet('db:stats', db.stats);
}

const SEEN_DAYS = 7; // a busca automática da Shopee não repete o mesmo produto por 7 dias

/**
 * Já foi postado há pouco? Chave única do produto, ex.: "shopee:123456" ou "link:https://...".
 * Copiadas de grupo e adicionadas por você seguem `clone.repeatHours` (0 = pode repetir sempre).
 */
export function wasSeenRecently(key, hours = Number(config.clone.repeatHours) || 0) {
  const t = db.seen[key];
  return !!t && Date.now() - t < hours * 3600e3;
}

/**
 * Precisa de aprovação antes de sair? `posting.approval`:
 * 'off' = nada; 'auto' = só as automáticas (grupos copiados, busca da Shopee, webhooks);
 * 'all' = tudo, até as adicionadas no painel. Agendadas por você nunca esperam.
 */
export function needsApproval(offer) {
  const mode = config.posting.approval || 'off';
  if (offer.forceApproval) return true;
  if (mode === 'off' || offer.scheduledAt || offer.skipApproval) return false;
  if (mode === 'all') return true;
  return !offer.manual || !!offer.webhook;
}

/**
 * Adiciona oferta na fila. offer = { key, store, title, price, oldPrice, discount,
 * imageUrl, link, coupon, score, manual }
 */
export function enqueue(offer) {
  const search = !offer.clone && !offer.manual; // achada pela busca da Shopee
  const seen = wasSeenRecently(offer.key, search ? SEEN_DAYS * 24 : undefined);
  if (seen || db.queue.some((q) => q.key === offer.key)) return false;
  const { skipApproval, forceApproval, ...rest } = offer;
  const q = { id: crypto.randomUUID(), createdAt: Date.now(), ...rest };
  if (needsApproval(offer)) q.approval = 'pending';
  db.queue.push(q);
  persistImage(q);
  track(q);
  if (q.approval === 'pending') emit('offer.pending', `Aguardando aprovação: ${short(q.title)}`, offerSummary(q));
  else emit('offer.queued', `Na fila: ${short(q.title)}`, offerSummary(q));
  return true;
}

const short = (t) => String(t || '').slice(0, 70);

/** Ofertas esperando aprovação, a mais antiga primeiro (é a que vence antes). */
export const pendingOffers = () => db.queue.filter((q) => q.approval === 'pending').sort((a, b) => a.createdAt - b.createdAt);

/** Aprova: a oferta entra na ordem da fila. `top` = vai direto para o topo. */
export function approveOffer(id, { top = false } = {}) {
  const o = getOffer(id);
  if (!o) return null;
  o.approval = 'approved';
  o.approvedAt = Date.now();
  if (top) o.pinnedAt = Date.now();
  track(o);
  emit('offer.approved', `Aprovada: ${short(o.title)}`, offerSummary(o));
  return o;
}

/** Reprova: sai da fila e fica no histórico como reprovada (não conta como falha). */
export function rejectOffer(id, reason = '') {
  const o = getOffer(id);
  if (!o) return null;
  db.queue = db.queue.filter((q) => q.id !== id);
  deleteImage(o);
  const h = { ...o, postedAt: Date.now(), result: 'rejeitado', rejectReason: reason || null };
  db.history.unshift(h);
  db.history = db.history.slice(0, 3000);
  db.stats.rejectedByDay[today()] = (db.stats.rejectedByDay[today()] || 0) + 1;
  saveOffer(h, 'rejected');
  save();
  emit('offer.rejected', `Reprovada: ${short(o.title)}`, offerSummary(o));
  return h;
}

/**
 * Ordem da fila (a primeira é a próxima a sair):
 * 1. as que você mandou para o topo (a mais recente primeiro);
 * 2. as adicionadas à mão (na ordem);
 * 3. com `mode` = 'fifo' (receber e já enviar), todo o resto na ordem de chegada; senão,
 *    as copiadas de grupos, conforme `mode`:
 *    'recent' = a mais nova primeiro (promoção fresca) · 'discount' = maior desconto ·
 *    'coupon' = as com cupom primeiro;
 * 4. Shopee por pontuação.
 * Ofertas esperando aprovação não entram.
 */
export function orderedQueue(mode = 'recent') {
  // agendadas só entram na ordem quando chega a hora
  const ready = db.queue.filter((q) => !q.waitingLink && q.approval !== 'pending' && !(q.scheduledAt > Date.now()));
  const pinned = ready.filter((q) => q.pinnedAt).sort((a, b) => b.pinnedAt - a.pinnedAt);
  const rest = ready.filter((q) => !q.pinnedAt);
  const manual = rest.filter((q) => q.manual).sort((a, b) => a.createdAt - b.createdAt);
  if (mode === 'fifo') {
    const arrival = rest.filter((q) => !q.manual).sort((a, b) => a.createdAt - b.createdAt);
    return [...pinned, ...manual, ...arrival];
  }
  const byRecent = (a, b) => b.createdAt - a.createdAt;
  const cmp = {
    recent: byRecent,
    discount: (a, b) => (b.discountPct || 0) - (a.discountPct || 0) || byRecent(a, b),
    coupon: (a, b) => (b.coupon ? 1 : 0) - (a.coupon ? 1 : 0) || byRecent(a, b),
  }[mode] || byRecent;
  const cloned = rest.filter((q) => q.clone && !q.manual).sort(cmp);
  const others = rest.filter((q) => !q.clone && !q.manual).sort((a, b) => (b.score || 0) - (a.score || 0));
  return [...pinned, ...manual, ...cloned, ...others];
}

export function nextOffer(mode) {
  return orderedQueue(mode)[0];
}

export const getOffer = (id) => db.queue.find((q) => q.id === id);

export const scheduledOffers = () => db.queue.filter((q) => q.scheduledAt && q.approval !== 'pending').sort((a, b) => a.scheduledAt - b.scheduledAt);

/** Manda a oferta para o topo da fila (ou tira do topo). */
export function pinOffer(id, pinned = true) {
  return updateOffer(id, { pinnedAt: pinned ? Date.now() : null });
}

// ---- Ofertas barradas ------------------------------------------------------------------
const today = () => new Date().toLocaleDateString('sv-SE'); // AAAA-MM-DD no fuso local

/** Guarda uma oferta que não entrou na fila, com o motivo, para você revisar. */
export function addBlocked(offer, reason) {
  const b = { id: crypto.randomUUID(), createdAt: Date.now(), ...offer, blockedReason: reason };
  db.blocked.unshift(b);
  for (const old of db.blocked.slice(100)) deleteImage(old);
  db.blocked = db.blocked.slice(0, 100);
  db.stats.blockedByDay[today()] = (db.stats.blockedByDay[today()] || 0) + 1;
  persistImage(b);
  saveOffer(b, 'blocked');
  save();
  emit('offer.blocked', `Barrada: ${short(b.title)} (${reason})`, { ...offerSummary(b), reason });
}

/** Tira da fila e guarda em "Barradas" (a foto continua, para poder liberar depois). */
export function blockQueued(offer, reason) {
  db.queue = db.queue.filter((q) => q.id !== offer.id);
  addBlocked(offer, reason);
}

export const getBlocked = () => db.blocked;

/**
 * "Postar mesmo assim": move a barrada para a fila (ignora o "já postado").
 * A validade continua contando de quando a oferta chegou. Retorna { offer } ou { error }.
 */
export function releaseBlocked(id, transform = (o) => o) {
  const b = db.blocked.find((x) => x.id === id);
  if (!b) return { error: 'Essa oferta não existe mais' };
  const { blockedReason, affiliateUrls, ...offer } = b;
  // barrada pela trava de comissão: você conferiu e liberou esses links
  if (affiliateUrls) offer.affiliateOk = affiliateUrls;
  offer.receivedAt ??= offer.createdAt;
  if (isExpired(offer)) return { error: 'Essa oferta venceu: o preço ou o cupom pode não valer mais' };
  db.blocked = db.blocked.filter((x) => x.id !== id);
  if (db.queue.some((q) => q.key === offer.key)) {
    saveOffer(b, 'removed');
    return { error: 'Essa oferta já está na fila' };
  }
  // liberada por você = já aprovada
  const q = { ...transform(offer), id: b.id, createdAt: Date.now(), pinnedAt: Date.now(), approval: 'approved' };
  db.queue.push(q);
  track(q);
  emit('offer.queued', `Liberada para a fila: ${short(q.title)}`, offerSummary(q));
  return { offer: q };
}

export function removeBlocked(id) {
  const b = db.blocked.find((x) => x.id === id);
  if (b) {
    deleteImage(b);
    saveOffer(b, 'removed');
  }
  db.blocked = db.blocked.filter((x) => x.id !== id);
}

export const getStats = () => db.stats;

/** Atualiza campos de uma oferta da fila (ex.: link gerado, "aguardando link"). */
export function updateOffer(id, fields) {
  const offer = db.queue.find((q) => q.id === id);
  if (!offer) return null;
  Object.assign(offer, fields);
  if ('imagePath' in fields) persistImage(offer);
  track(offer);
  return offer;
}

/** Volta a tentar as ofertas "aguardando link" (ex.: depois de capturar a sessão de novo). */
export function retryWaitingLinks() {
  let n = 0;
  for (const q of db.queue) if (q.waitingLink) {
    delete q.waitingLink;
    track(q);
    n++;
  }
  return n;
}

/** `extra` = detalhes do envio (grupos que receberam, Instagram...). */
export function markPosted(offer, result, extra = {}) {
  db.queue = db.queue.filter((q) => q.id !== offer.id);
  deleteImage(offer);
  db.seen[offer.key] = Date.now();
  const h = { ...offer, ...extra, postedAt: Date.now(), result };
  db.history.unshift(h);
  db.history = db.history.slice(0, 3000); // ~2 meses a 40/dia, para o relatório
  saveOffer(h, historyStatus(h));
  save();
  if (result === 'ok') emit('offer.posted', `Postada em ${extra.sentTo?.length ?? '?'} grupo(s): ${short(offer.title)}`, { ...offerSummary(h), groups: extra.sentTo?.length ?? null });
  else emit('offer.failed', `Falhou ao postar: ${short(offer.title)}`, offerSummary(h), 'error');
  return h;
}

export function removeFromQueue(id) {
  const offer = db.queue.find((q) => q.id === id);
  if (offer) {
    deleteImage(offer);
    saveOffer(offer, 'removed');
  }
  db.queue = db.queue.filter((q) => q.id !== id);
}

export function postedToday() {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return db.history.filter((h) => h.postedAt >= start.getTime() && h.result === 'ok').length;
}

export const getQueue = () => db.queue;
export const getHistory = () => db.history;

// ---- Validade ---------------------------------------------------------------------------
// Cupom e promoção relâmpago acabam rápido: oferta parada na fila por muito tempo não sai.
const SHOPEE_HOURS = 24;

const hasCoupon = (q) => !!q.coupon || !!(q.couponPrice && q.price && q.couponPrice < q.price);

const COUPON_POST_HOURS = 2; // post de cupom que não conseguiu sair (WhatsApp fora, madrugada): não anuncia cupom velho

/**
 * Quando a oferta vence (ms), ou null se não vence. Vale o prazo mais curto entre:
 * com cupom (também as adicionadas à mão): `clone.couponMaxAgeHours`;
 * copiada de grupo: `clone.maxAgeHours`; Shopee: 24h. À mão e sem cupom não vence.
 */
export function expiresAt(q) {
  // cupom com data de fim informada: vale a data
  if (q.validUntil) return q.validUntil;
  // agendada: a validade conta a partir da hora marcada
  const base = q.scheduledAt ?? q.receivedAt ?? q.createdAt ?? Date.now();
  const limits = [];
  const couponHours = Number(config.clone.couponMaxAgeHours);
  if (couponHours > 0 && hasCoupon(q)) limits.push((Math.max(q.couponAt ?? base, q.scheduledAt ?? 0)) + couponHours * 3600e3);
  if (q.kind === 'cupom' && !q.manual) limits.push(base + COUPON_POST_HOURS * 3600e3);
  if (!q.manual) limits.push(base + (q.clone ? Number(config.clone.maxAgeHours) || 6 : SHOPEE_HOURS) * 3600e3);
  return limits.length ? Math.min(...limits) : null;
}

export function isExpired(q) {
  const t = expiresAt(q);
  return t !== null && Date.now() >= t;
}

/** Ofertas sendo enviadas agora: não podem ser apagadas no meio do envio. */
export const inFlight = new Set();

/** Tira da fila as ofertas vencidas e apaga as imagens delas. Retorna quantas saíram. */
export function pruneQueue() {
  const expired = new Set(db.queue.filter((q) => !inFlight.has(q.id) && isExpired(q)));
  if (!expired.size) return 0;
  for (const q of expired) {
    deleteImage(q);
    saveOffer(q, 'expired');
    emit('offer.expired', `Venceu na fila: ${short(q.title)}`, offerSummary(q), 'warn');
    console.log(`[fila] venceu e saiu: "${String(q.title).slice(0, 50)}"`);
  }
  db.queue = db.queue.filter((q) => !expired.has(q));
  db.stats.expiredByDay[today()] = (db.stats.expiredByDay[today()] || 0) + expired.size;
  save();
  return expired.size;
}

export const expiredToday = () => db.stats.expiredByDay[today()] || 0;

/**
 * Cupons vistos nas mensagens copiadas. coupon = { code, store, title, link }.
 * Guarda a última oferta em que apareceu e quantas vezes foi visto. `notice` = quando veio num
 * aviso de cupom (e não junto de um produto), com o benefício em `title`.
 */
export function recordCoupon({ code, store, title, link, notice = null }) {
  const c = db.coupons[code] || { code, store, firstSeen: Date.now(), count: 0 };
  Object.assign(c, { store, title, link, lastSeen: Date.now(), count: c.count + 1 });
  if (notice) Object.assign(c, { notice, benefit: title, noticeLink: link });
  db.coupons[code] = c;
  save();
}

export function getCoupons() {
  return Object.values(db.coupons).sort((a, b) => b.lastSeen - a.lastSeen);
}

export function removeCoupon(code) {
  delete db.coupons[code];
  save();
}

/** Apaga cupons não vistos há `keepDays` e entradas antigas de "já postado". */
export function pruneOld(keepDays = 7) {
  let changed = false;
  for (const [code, c] of Object.entries(db.coupons)) {
    if (Date.now() - c.lastSeen > keepDays * 86400e3) {
      delete db.coupons[code];
      changed = true;
    }
  }
  for (const [key, t] of Object.entries(db.seen)) {
    if (Date.now() - t > SEEN_DAYS * 86400e3) {
      delete db.seen[key];
      changed = true;
    }
  }
  if (changed) save();
}

/**
 * Faxina das fotos (ao ligar e de hora em hora): barrada que venceu não pode mais ser liberada,
 * então perde a foto; arquivo que não é de nenhuma oferta sai do disco e do banco.
 */
export async function cleanOrphanMedia(mediaDir) {
  for (const b of db.blocked) {
    if (!b.imagePath || !isExpired(b)) continue;
    deleteImage(b);
    b.imagePath = null;
    saveOffer(b, 'blocked');
  }
  const used = new Set([...db.queue, ...db.blocked].map((q) => q.imagePath && path.basename(q.imagePath)).filter(Boolean));
  for (const f of fs.readdirSync(mediaDir)) {
    if (used.has(f)) continue;
    const file = path.join(mediaDir, f);
    // foto recém-baixada pode ser de uma oferta que ainda está entrando na fila
    const age = Date.now() - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0);
    if (age > 10 * 60e3) fs.rm(file, { force: true }, () => {});
  }
  for (const name of await listFiles('media/')) if (diskPersists || !used.has(path.basename(name))) deleteFile(name);
}

// Disco que sobrevive a deploys (volume do Railway): a foto fica só nele, sem ocupar o banco.
const diskPersists = !!process.env.RAILWAY_VOLUME_MOUNT_PATH || process.env.DISK_PERSISTS === '1';

/** Sem disco permanente, copia a foto da oferta para o banco (sobrevive a deploys). */
function persistImage(offer) {
  if (diskPersists || !offer.imagePath || !isReady()) return;
  try {
    saveFile(`media/${path.basename(offer.imagePath)}`, fs.readFileSync(offer.imagePath));
  } catch {}
}

function deleteImage(offer) {
  if (!offer.imagePath) return;
  fs.rm(offer.imagePath, { force: true }, () => {});
  if (isReady()) deleteFile(`media/${path.basename(offer.imagePath)}`);
}
