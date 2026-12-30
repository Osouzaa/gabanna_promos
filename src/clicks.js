// Contagem de cliques. O WhatsApp não informa quem abriu um link, então o link do post passa pelo
// nosso endereço (/r/<código>), que soma o clique e manda a pessoa para o link de afiliado.
//   - Fica desligado até você escolher os grupos em Cliques: só neles o link muda.
//   - Cada grupo recebe um código próprio (dá para comparar os grupos).
//   - Não guarda IP nem aparelho: para não contar a mesma pessoa duas vezes no dia usa um resumo
//     com sal sorteado, só na memória.
//   - Amazon fica de fora: o programa dela é restritivo com link que esconde o destino.
import crypto from 'node:crypto';
import { config } from './config.js';
import { kvList, kvSet, kvDel } from './store.js';

const PREFIX = 'click:';
const KEEP_DAYS = 90; // depois disso o link antigo leva para a página inicial
const BOT = /bot|crawl|spider|preview|externalhit|whatsapp|telegram|slack|discord|curl|wget|python|headless|monitor/i;
export const UNTRACKED_STORES = ['Amazon'];

const links = new Map(); // código → { offerId, title, store, url, at, jids: [], n: { dia: { grupo: [cliques, pessoas] } } }
let salt = { day: '', key: null, seen: new Set() };

const pad = (n) => String(n).padStart(2, '0');
export const dayOf = (t = Date.now()) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export async function initClicks() {
  links.clear();
  for (const { k, v } of await kvList(PREFIX)) if (v?.url) links.set(k.slice(PREFIX.length), v);
  pruneClicks();
}

export function pruneClicks(now = Date.now()) {
  for (const [code, l] of links) {
    if (now - l.at < KEEP_DAYS * 864e5) continue;
    links.delete(code);
    kvDel(PREFIX + code);
  }
}

export const trackedGroups = () => (Array.isArray(config.clicks?.groups) ? config.clicks.groups : []);

/**
 * Só troca o link da loja se o endereço for um domínio próprio. O endereço que a hospedagem dá
 * (algo.up.railway.app) é comprido e parece suspeito no grupo: nele o post sai com o link da loja.
 */
export function canTrack(base) {
  try {
    const u = new URL(base);
    return u.protocol === 'https:' && !/\.(railway\.app|onrender\.com)$/i.test(u.hostname);
  } catch {
    return false;
  }
}

/** Prepara a contagem de uma oferta. Devolve uma função: grupo → link que vai nele (ou o próprio link). */
export function trackOffer(offer, base) {
  let code = null;
  return (jid) => {
    if (!trackedGroups().includes(jid) || UNTRACKED_STORES.includes(offer.store) || !canTrack(base) || !/^https?:\/\//.test(offer.link || '')) return offer.link;
    if (!code) {
      do code = crypto.randomBytes(5).toString('hex'); while (links.has(code));
      links.set(code, { offerId: offer.id, title: String(offer.title || '').slice(0, 160), store: offer.store, url: offer.link, at: Date.now(), jids: [], n: {} });
    }
    const l = links.get(code);
    if (!l.jids.includes(jid)) l.jids.push(jid);
    kvSet(PREFIX + code, l);
    return `${base}/r/${code}${l.jids.indexOf(jid)}`;
  };
}

/** Rota pública do clique. Só leva a endereços que o próprio robô gravou. */
export function clickRoute(req, res) {
  const [, code, idx] = String(req.params.code).match(/^([a-f0-9]{10})(\d{1,3})$/) || [];
  const l = links.get(code);
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  if (!l || !l.jids[idx]) return res.redirect(302, '/');
  const ua = String(req.get('user-agent') || '');
  if (req.method === 'GET' && ua && !BOT.test(ua)) count(code, l, idx, `${req.ip}|${ua}`);
  res.redirect(302, l.url);
}

function count(code, l, idx, who) {
  const day = dayOf();
  if (salt.day !== day) salt = { day, key: crypto.randomBytes(16), seen: new Set() };
  const id = crypto.createHmac('sha256', salt.key).update(`${code}${idx}|${who}`).digest('base64url').slice(0, 16);
  const c = ((l.n[day] ||= {})[idx] ||= [0, 0]);
  c[0]++;
  if (!salt.seen.has(id)) {
    c[1]++;
    if (salt.seen.size < 200e3) salt.seen.add(id);
  }
  kvSet(PREFIX + code, l);
}

/** Resumo dos últimos `days` dias, por loja, grupo, dia e oferta. */
export function clicksReport(days = 7, now = Date.now()) {
  const list = Array.from({ length: days }, (_, i) => {
    const d = new Date(now);
    d.setDate(d.getDate() - (days - 1 - i));
    return dayOf(d);
  });
  const total = { clicks: 0, people: 0 };
  const byDay = Object.fromEntries(list.map((d) => [d, 0]));
  const stores = {};
  const groups = {};
  const offers = [];
  for (const l of links.values()) {
    const o = { id: l.offerId, title: l.title, store: l.store, at: l.at, clicks: 0, people: 0 };
    for (const day of list) {
      for (const [idx, [clicks, people]] of Object.entries(l.n[day] || {})) {
        byDay[day] += clicks;
        for (const t of [total, o, (stores[l.store || 'Outra'] ||= { clicks: 0, people: 0 }), (groups[l.jids[idx]] ||= { clicks: 0, people: 0 })]) {
          t.clicks += clicks;
          t.people += people;
        }
      }
    }
    if (o.clicks || list.includes(dayOf(l.at))) offers.push(o);
  }
  offers.sort((a, b) => b.clicks - a.clicks || b.at - a.at);
  return { days, total, posts: offers.length, byDay: Object.entries(byDay).map(([day, clicks]) => ({ day, clicks })), stores, groups, offers: offers.slice(0, 50) };
}
