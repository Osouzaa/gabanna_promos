// Cupons automáticos: lê as páginas de cupons do Pelando (uma por loja; o robots.txt do site
// permite). O link vira o seu na hora de enviar; link que não dá para converter fica de fora.
import { config, saveConfig } from '../config.js';
import { kvGet, kvSet } from '../store.js';
import { enqueue, getQueue, recordCoupon } from '../db.js';
import { COUPON_STORES, couponKind, cleanCode } from '../coupons.js';
import { buildCoupon, couponLink, couponOffer } from './coupon-post.js';
import { emit } from '../events.js';

const BASE = 'https://www.pelando.com.br/cupons-de-descontos/';
const SLUGS = { 'Mercado Livre': 'mercado-livre', Shopee: 'shopee', Amazon: 'amazon', Magalu: 'magalu' };
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36';
export const BLOCKED = 'O Pelando recusou o acesso deste servidor (403). O site bloqueia pedidos vindos da hospedagem; a configuração está certa. Os grupos copiados e as APIs das lojas não dependem dele.';
const PAUSE_MS = 3000; // entre uma loja e outra
const REPEAT_MS = 24 * 3600e3; // o mesmo código não sai sozinho duas vezes no dia

export const FEED_DEFAULTS = { enabled: true, everyMinutes: 30, stores: COUPON_STORES, autoPost: false, maxPerRun: 2, minTemperature: 100 };
export const feedConfig = () => ({ ...FEED_DEFAULTS, ...(config.couponFeed || {}) });

const state = { items: [], lastRun: null, error: null };
let sent = {}; // id ou loja:código → quando saiu
let running = null;
let timer = null;

export async function initCouponFeed() {
  const saved = await kvGet('coupons:feed').catch(() => null);
  if (saved) {
    state.items = saved.items || [];
    state.lastRun = saved.lastRun || null;
    sent = saved.sent || {};
  }
  schedule();
}

function schedule(delay) {
  clearTimeout(timer);
  const c = feedConfig();
  if (!c.enabled) return;
  const every = c.everyMinutes * 60e3;
  const wait = delay ?? (state.lastRun ? Math.max(20e3, state.lastRun + every - Date.now()) : 20e3);
  timer = setTimeout(() => refreshCoupons().finally(() => schedule(every)), wait);
  timer.unref?.();
}

export const stopCouponFeed = () => clearTimeout(timer);

export function saveFeedConfig(patch = {}) {
  const c = feedConfig();
  const num = (v, min, max, old) => (v === undefined || v === '' || !Number.isFinite(Number(v)) ? old : Math.min(max, Math.max(min, Math.round(Number(v)))));
  config.couponFeed = {
    enabled: patch.enabled === undefined ? c.enabled : !!patch.enabled,
    autoPost: patch.autoPost === undefined ? c.autoPost : !!patch.autoPost,
    everyMinutes: num(patch.everyMinutes, 10, 720, c.everyMinutes),
    maxPerRun: num(patch.maxPerRun, 1, 10, c.maxPerRun),
    minTemperature: num(patch.minTemperature, 0, 5000, c.minTemperature),
    stores: Array.isArray(patch.stores) ? COUPON_STORES.filter((s) => patch.stores.includes(s)) : c.stores,
  };
  saveConfig();
  schedule();
  return config.couponFeed;
}

const unescapeHtml = (s) =>
  String(s).replace(/&quot;/g, '"').replace(/&#34;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#x2F;/g, '/').replace(/&amp;/g, '&');

/** O botão "Pegar cupom" é um redirecionador do Pelando; o endereço da loja vem dentro dele. */
function storeUrl(chunk) {
  const token = chunk.match(/https:\/\/dpl\.pelando\.com\.br\/r\/[\w-]+\.([\w-]+)\./)?.[1];
  if (!token) return '';
  try {
    const url = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')).url;
    return /^https?:\/\//.test(url) ? url : '';
  } catch {
    return '';
  }
}

/** "Cupom Mercado Livre oferece 15% OFF..." → "15% OFF..." */
const benefitOf = (name, store) => {
  const t = String(name).replace(/^cupom\s+/i, '').replace(new RegExp(`^(do |da )?${store}\\s*`, 'i'), '').replace(/^(oferece|d[aá]|com|de)\s+/i, '').trim();
  return (t.charAt(0).toUpperCase() + t.slice(1)).slice(0, 120);
};

/** Cupons ativos na página de uma loja. */
export function parseCouponPage(html, store) {
  const names = new Map();
  const ld = html.match(/<script[^>]*id="coupon-store-graph"[^>]*>([\s\S]*?)<\/script>/);
  if (!ld) throw new Error('O Pelando mudou a página de cupons');
  for (const g of JSON.parse(ld[1])['@graph'] || []) {
    if (g['@type'] === 'Offer') names.set(String(g['@id']).split('#offer-')[1], { name: g.name, url: g.url });
  }
  const items = [];
  for (const chunk of html.split('<article').slice(1)) {
    const card = chunk.split('</article>')[0];
    const id = card.match(/data-deal-id="([\w-]+)"/)?.[1];
    const info = names.get(id);
    if (!info || /data-status="expired"/.test(card)) continue;
    const code = cleanCode(unescapeHtml(card.match(/data-copy-code="([^"]*)"/)?.[1] || ''));
    const temperature = Number(unescapeHtml(card).match(/"initialTemperature":\s*(?:\[0,\s*)?(-?\d+)/)?.[1] || 0);
    const url = storeUrl(card);
    if (!code && !url) continue;
    items.push({ id, store, code: code.length >= 3 ? code : '', title: info.name, benefit: benefitOf(info.name, store), url, source: info.url, temperature });
  }
  return items;
}

/** Busca de novo em todas as lojas marcadas. Uma busca por vez. */
export function refreshCoupons() {
  running ??= run().finally(() => (running = null));
  return running;
}

async function run() {
  const c = feedConfig();
  const found = [];
  const errors = [];
  for (const [i, store] of c.stores.entries()) {
    if (i) await new Promise((r) => setTimeout(r, PAUSE_MS));
    try {
      const res = await fetch(BASE + SLUGS[store], { headers: { 'user-agent': UA, 'accept-language': 'pt-BR' }, signal: AbortSignal.timeout(30e3) });
      if (res.status === 403) {
        // o bloqueio é do servidor, não da loja: não insiste nas outras páginas e mantém o que já tinha
        errors.splice(0, errors.length, BLOCKED);
        found.splice(0, found.length, ...state.items);
        break;
      }
      if (!res.ok) throw new Error(`Pelando respondeu ${res.status}`);
      found.push(...parseCouponPage(await res.text(), store));
    } catch (err) {
      errors.push(`${store}: ${err.message}`);
      found.push(...state.items.filter((x) => x.store === store)); // mantém o que já tinha
    }
  }
  const before = new Map(state.items.map((x) => [x.id, x.seenAt]));
  state.items = found.map((x) => ({ ...x, seenAt: before.get(x.id) || Date.now() }));
  state.lastRun = Date.now();
  state.error = errors.join(' · ') || null;
  if (state.error) console.error('[cupons]', state.error);
  if (c.autoPost) await autoQueue(c);
  persist();
}

const codeKey = (x) => `${x.store}:${x.code || x.url}`;
const wasSent = (x) => Date.now() - Math.max(sent[x.id] || 0, sent[codeKey(x)] || 0) < REPEAT_MS;
const blockedByRules = (x) => !!x.code && ['remove', 'replace'].includes(couponKind(x.code));

/** Postagem automática: os mais bem votados que ainda não saíram. */
async function autoQueue(c) {
  const best = state.items
    .filter((x) => x.temperature >= c.minTemperature && !wasSent(x) && !blockedByRules(x))
    .sort((a, b) => b.temperature - a.temperature);
  let n = 0;
  for (const item of best) {
    if (n >= c.maxPerRun) break;
    try {
      const r = await queueCoupon(item.id, { auto: true });
      if (r.ok) n++;
    } catch (err) {
      console.log(`[cupons] não entrou na fila (${item.code || item.title}): ${err.message}`);
    }
  }
  if (n) emit('coupons.auto', `Cupons: ${n} para a fila`, { added: n });
}

/** Cupom encontrado + o seu link. Se o link não virar seu, sai só o código. */
export async function draftCoupon(id) {
  const item = state.items.find((x) => x.id === id);
  if (!item) throw new Error('Esse cupom não está mais na lista');
  const r = item.url ? await couponLink(item.url, item.store).catch((err) => ({ link: '', warning: err.message })) : { link: '', warning: null };
  const link = r.warning ? '' : r.link;
  if (!link && !item.code) throw new Error(r.warning || 'Cupom sem código e sem link');
  const form = { store: item.store, coupons: item.code ? `${item.code} - ${item.benefit}` : '', title: item.code ? '' : item.benefit.slice(0, 100) };
  const built = await buildCoupon({ ...form, finalLink: link });
  return { item, form, built, warning: r.warning ? `Não consegui gerar o SEU link: o post vai sem link. ${r.warning.split(' O link vai')[0]}` : null };
}

export async function queueCoupon(id, { postNow = false, auto = false } = {}) {
  const { item, form, built, warning } = await draftCoupon(id);
  const offer = await couponOffer(built, form);
  // automático respeita a aprovação, se você usa
  const approval = auto ? { forceApproval: (config.posting.approval || 'off') !== 'off' } : { skipApproval: postNow };
  if (!enqueue({ ...offer, ...approval })) return { ok: false, error: 'Esse cupom já está na fila' };
  if (item.code) recordCoupon({ code: item.code, store: item.store, title: item.benefit, link: built.link });
  sent[item.id] = sent[codeKey(item)] = Date.now();
  persist();
  return { ok: true, queueId: getQueue().find((o) => o.key === offer.key)?.id, warning };
}

function persist() {
  for (const [k, t] of Object.entries(sent)) if (Date.now() - t > 7 * 86400e3) delete sent[k];
  kvSet('coupons:feed', { items: state.items, lastRun: state.lastRun, sent });
}

export function feedView() {
  return {
    config: feedConfig(),
    lastRun: state.lastRun,
    error: state.error,
    items: state.items
      .map((x) => ({ ...x, url: undefined, hasLink: !!x.url, sent: wasSent(x), blocked: blockedByRules(x) }))
      .sort((a, b) => b.seenAt - a.seenAt || b.temperature - a.temperature),
  };
}
