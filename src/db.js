// Armazenamento simples em JSON (suficiente para uso pessoal).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './paths.js';

const FILE = path.join(DATA_DIR, 'db.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

// blocked = ofertas que não entraram na fila (filtro ou produto que não confere), para revisar
const empty = { queue: [], history: [], seen: {}, coupons: {}, blocked: [], stats: { blockedByDay: {} } };
const db = fs.existsSync(FILE) ? { ...empty, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) } : empty;

export function save() {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, FILE);
}

const SEEN_DAYS = 7; // não repete o mesmo produto por 7 dias

/** Chave única do produto, ex.: "shopee:123456" ou "link:https://..." */
export function wasSeenRecently(key) {
  const t = db.seen[key];
  return t && Date.now() - t < SEEN_DAYS * 86400e3;
}

/**
 * Adiciona oferta na fila. offer = { key, store, title, price, oldPrice, discount,
 * imageUrl, link, coupon, score, manual }
 */
export function enqueue(offer) {
  if (wasSeenRecently(offer.key) || db.queue.some((q) => q.key === offer.key)) return false;
  db.queue.push({ id: crypto.randomUUID(), createdAt: Date.now(), ...offer });
  save();
  return true;
}

/**
 * Ordem da fila (a primeira é a próxima a sair):
 * 1. as que você mandou para o topo (a mais recente primeiro);
 * 2. as adicionadas à mão (na ordem);
 * 3. as copiadas de grupos, conforme `mode`:
 *    'recent' = a mais nova primeiro (promoção fresca) · 'discount' = maior desconto ·
 *    'coupon' = as com cupom primeiro;
 * 4. Shopee por pontuação.
 */
export function orderedQueue(mode = 'recent') {
  const ready = db.queue.filter((q) => !q.waitingLink);
  const pinned = ready.filter((q) => q.pinnedAt).sort((a, b) => b.pinnedAt - a.pinnedAt);
  const rest = ready.filter((q) => !q.pinnedAt);
  const manual = rest.filter((q) => q.manual).sort((a, b) => a.createdAt - b.createdAt);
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

/** "Postar mesmo assim": move a barrada para a fila (ignora o "já postado"). */
export function releaseBlocked(id) {
  const b = db.blocked.find((x) => x.id === id);
  if (!b) return null;
  db.blocked = db.blocked.filter((x) => x.id !== id);
  const { blockedReason, ...offer } = b;
  if (db.queue.some((q) => q.key === offer.key)) {
    save();
    return null;
  }
  const q = { ...offer, id: crypto.randomUUID(), createdAt: Date.now(), pinnedAt: Date.now() };
  db.queue.push(q);
  save();
  return q;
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

/**
 * Limpa a fila automática antiga: Shopee com mais de 24h, copiadas de grupo com mais de
 * `cloneMaxAgeHours` (promoção relâmpago acaba rápido). Apaga as imagens dessas ofertas.
 */
export function pruneQueue(cloneMaxAgeHours = 6) {
  const before = db.queue.length;
  const keep = [];
  for (const q of db.queue) {
    const age = Date.now() - q.createdAt;
    const expired = !q.manual && (q.clone ? age > cloneMaxAgeHours * 3600e3 : age > 86400e3);
    if (expired) deleteImage(q);
    else keep.push(q);
  }
  db.queue = keep;
  if (db.queue.length !== before) save();
}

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
