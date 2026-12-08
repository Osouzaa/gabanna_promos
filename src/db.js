// Armazenamento simples em JSON (suficiente para uso pessoal).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './paths.js';
import { config } from './config.js';

const FILE = path.join(DATA_DIR, 'db.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

// blocked = ofertas que não entraram na fila (filtro ou produto que não confere), para revisar
const empty = { queue: [], history: [], seen: {}, coupons: {}, blocked: [], stats: { blockedByDay: {} } };
const db = fs.existsSync(FILE) ? { ...empty, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) } : empty;
// db.json de versões anteriores não tem todos os contadores
db.stats.blockedByDay ??= {};
db.stats.expiredByDay ??= {};

export function save() {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, FILE);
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
 * Adiciona oferta na fila. offer = { key, store, title, price, oldPrice, discount,
 * imageUrl, link, coupon, score, manual }
 */
export function enqueue(offer) {
  const search = !offer.clone && !offer.manual; // achada pela busca da Shopee
  const seen = wasSeenRecently(offer.key, search ? SEEN_DAYS * 24 : undefined);
  if (seen || db.queue.some((q) => q.key === offer.key)) return false;
  db.queue.push({ id: crypto.randomUUID(), createdAt: Date.now(), ...offer });
  save();
  return true;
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
 */
export function orderedQueue(mode = 'recent') {
  // agendadas só entram na ordem quando chega a hora
  const ready = db.queue.filter((q) => !q.waitingLink && !(q.scheduledAt > Date.now()));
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

export const scheduledOffers = () => db.queue.filter((q) => q.scheduledAt).sort((a, b) => a.scheduledAt - b.scheduledAt);

/** Manda a oferta para o topo da fila (ou tira do topo). */
export function pinOffer(id, pinned = true) {
  return updateOffer(id, { pinnedAt: pinned ? Date.now() : null });
}

// ---- Ofertas barradas ------------------------------------------------------------------
const today = () => new Date().toLocaleDateString('sv-SE'); // AAAA-MM-DD no fuso local

/** Guarda uma oferta que não entrou na fila, com o motivo, para você revisar. */
export function addBlocked(offer, reason) {
  db.blocked.unshift({ id: crypto.randomUUID(), createdAt: Date.now(), ...offer, blockedReason: reason });
  for (const old of db.blocked.slice(100)) deleteImage(old);
  db.blocked = db.blocked.slice(0, 100);
  db.stats.blockedByDay[today()] = (db.stats.blockedByDay[today()] || 0) + 1;
  save();
}

export const getBlocked = () => db.blocked;

/**
 * "Postar mesmo assim": move a barrada para a fila (ignora o "já postado").
 * A validade continua contando de quando a oferta chegou. Retorna { offer } ou { error }.
 */
export function releaseBlocked(id, transform = (o) => o) {
  const b = db.blocked.find((x) => x.id === id);
  if (!b) return { error: 'Essa oferta não existe mais' };
  const { blockedReason, ...offer } = b;
  offer.receivedAt ??= offer.createdAt;
  if (isExpired(offer)) return { error: 'Essa oferta venceu: o preço ou o cupom pode não valer mais' };
  db.blocked = db.blocked.filter((x) => x.id !== id);
  if (db.queue.some((q) => q.key === offer.key)) {
    save();
    return { error: 'Essa oferta já está na fila' };
  }
  const q = { ...transform(offer), id: crypto.randomUUID(), createdAt: Date.now(), pinnedAt: Date.now() };
  db.queue.push(q);
  save();
  return { offer: q };
}

export function removeBlocked(id) {
  const b = db.blocked.find((x) => x.id === id);
  if (b) deleteImage(b);
  db.blocked = db.blocked.filter((x) => x.id !== id);
  save();
}

export const getStats = () => db.stats;

/** Atualiza campos de uma oferta da fila (ex.: link gerado, "aguardando link"). */
export function updateOffer(id, fields) {
  const offer = db.queue.find((q) => q.id === id);
  if (!offer) return null;
  Object.assign(offer, fields);
  save();
  return offer;
}

/** Volta a tentar as ofertas "aguardando link" (ex.: depois de capturar a sessão de novo). */
export function retryWaitingLinks() {
  let n = 0;
  for (const q of db.queue) if (q.waitingLink) {
    delete q.waitingLink;
    n++;
  }
  if (n) save();
  return n;
}

export function markPosted(offer, result) {
  db.queue = db.queue.filter((q) => q.id !== offer.id);
  deleteImage(offer);
  db.seen[offer.key] = Date.now();
  db.history.unshift({ ...offer, postedAt: Date.now(), result });
  db.history = db.history.slice(0, 3000); // ~2 meses a 40/dia, para o relatório
  save();
}

export function removeFromQueue(id) {
  const offer = db.queue.find((q) => q.id === id);
  if (offer) deleteImage(offer);
  db.queue = db.queue.filter((q) => q.id !== id);
  save();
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

/**
 * Quando a oferta vence (ms), ou null se não vence. Vale o prazo mais curto entre:
 * com cupom (também as adicionadas à mão): `clone.couponMaxAgeHours`;
 * copiada de grupo: `clone.maxAgeHours`; Shopee: 24h. À mão e sem cupom não vence.
 */
export function expiresAt(q) {
  // agendada: a validade conta a partir da hora marcada
  const base = q.scheduledAt ?? q.receivedAt ?? q.createdAt ?? Date.now();
  const limits = [];
  const couponHours = Number(config.clone.couponMaxAgeHours);
  if (couponHours > 0 && hasCoupon(q)) limits.push((Math.max(q.couponAt ?? base, q.scheduledAt ?? 0)) + couponHours * 3600e3);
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
 * Guarda a última oferta em que apareceu e quantas vezes foi visto.
 */
export function recordCoupon({ code, store, title, link }) {
  const c = db.coupons[code] || { code, store, firstSeen: Date.now(), count: 0 };
  Object.assign(c, { store, title, link, lastSeen: Date.now(), count: c.count + 1 });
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

/** Apaga imagens baixadas que não pertencem a nenhuma oferta da fila. */
export function cleanOrphanMedia(mediaDir) {
  const used = new Set([...db.queue, ...db.blocked].map((q) => q.imagePath && path.basename(q.imagePath)).filter(Boolean));
  for (const f of fs.readdirSync(mediaDir)) {
    if (!used.has(f)) fs.rm(path.join(mediaDir, f), { force: true }, () => {});
  }
}

function deleteImage(offer) {
  if (offer.imagePath) fs.rm(offer.imagePath, { force: true }, () => {});
}
