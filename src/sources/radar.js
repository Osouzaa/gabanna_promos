// Radar de ofertas: procura promoções em sites de ofertas e manda para a sua fila com o seu link.
//
// Provedores:
//   - Pelando (pelando.com.br/recentes): a página lista as ofertas novas num JSON-LD e cada oferta
//     tem o link original da loja (sourceUrl). O robots.txt do site permite a leitura.
//   - Qualquer feed RSS/Atom que você cadastrar (blogs de promoção, canais, etc.).
//
// Cada oferta encontrada passa pelo mesmo caminho das mensagens dos grupos (processText): o link
// vira o seu, cupons seguem as suas regras, filtros e aprovação valem igual. Vai devagar: uma
// página por vez, com intervalo, e no máximo `maxPerRun` ofertas por rodada.
import { BLOCKED } from './coupon-feed.js';
import { config, saveConfig } from '../config.js';
import { kvGet, kvSet } from '../store.js';
import { processText } from '../clone.js';
import { enqueue, addBlocked, getQueue } from '../db.js';
import { emit } from '../events.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36';
const PELANDO = 'https://www.pelando.com.br';
const PAUSE_MS = 4000; // entre uma página e outra
const SEEN_MAX = 3000;

export const RADAR_DEFAULTS = {
  enabled: false,
  everyMinutes: 20,
  pelando: true,
  minTemperature: 0, // "temperatura" do Pelando (votos da comunidade)
  stores: ['Mercado Livre', 'Shopee', 'Amazon', 'Magalu'],
  keywords: [], // só ofertas com alguma dessas palavras (vazio = todas)
  blockWords: [], // nunca ofertas com essas palavras
  maxPerRun: 8,
  rss: [], // [{ name, url, enabled }]
};

export const radarState = { running: false, lastRun: null, lastError: null, nextRun: null, results: [], totals: { found: 0, queued: 0, pending: 0, blocked: 0, ignored: 0 } };
let seen = new Set();
let timer = null;

export const radarConfig = () => ({ ...RADAR_DEFAULTS, ...(config.radar || {}) });

export async function initRadar() {
  const saved = await kvGet('radar:seen').catch(() => null);
  if (Array.isArray(saved)) seen = new Set(saved);
  const st = await kvGet('radar:state').catch(() => null);
  if (st) Object.assign(radarState, { lastRun: st.lastRun, results: st.results || [], totals: { ...radarState.totals, ...st.totals } }, { running: false });
  schedule();
}

/** (Re)agenda a próxima rodada conforme a configuração. */
export function schedule() {
  clearTimeout(timer);
  timer = null;
  const c = radarConfig();
  if (!c.enabled) {
    radarState.nextRun = null;
    return;
  }
  const every = Math.max(5, Number(c.everyMinutes) || 20) * 60e3;
  const wait = radarState.lastRun ? Math.max(15e3, radarState.lastRun + every - Date.now()) : 15e3;
  radarState.nextRun = Date.now() + wait;
  timer = setTimeout(() => runRadar().finally(schedule), wait);
  timer.unref?.();
}

export function stopRadar() {
  clearTimeout(timer);
  timer = null;
}

export function saveRadarConfig(patch = {}) {
  const c = radarConfig();
  const list = (v) => (Array.isArray(v) ? v : String(v || '').split(/[\n,]/)).map((s) => String(s).trim()).filter(Boolean).slice(0, 50);
  const next = {
    ...c,
    enabled: patch.enabled !== undefined ? !!patch.enabled : c.enabled,
    pelando: patch.pelando !== undefined ? !!patch.pelando : c.pelando,
    everyMinutes: patch.everyMinutes !== undefined ? Math.min(720, Math.max(5, Number(patch.everyMinutes) || 20)) : c.everyMinutes,
    minTemperature: patch.minTemperature !== undefined ? Math.max(0, Number(patch.minTemperature) || 0) : c.minTemperature,
    maxPerRun: patch.maxPerRun !== undefined ? Math.min(30, Math.max(1, Number(patch.maxPerRun) || 8)) : c.maxPerRun,
    stores: patch.stores !== undefined ? list(patch.stores) : c.stores,
    keywords: patch.keywords !== undefined ? list(patch.keywords).map((s) => s.toLowerCase()) : c.keywords,
    blockWords: patch.blockWords !== undefined ? list(patch.blockWords).map((s) => s.toLowerCase()) : c.blockWords,
    rss: patch.rss !== undefined ? normRss(patch.rss) : c.rss,
  };
  config.radar = next;
  saveConfig();
  schedule();
  return next;
}

function normRss(v) {
  if (!Array.isArray(v)) return [];
  return v
    .map((f) => ({ name: String(f?.name || '').trim().slice(0, 60), url: String(f?.url || '').trim(), enabled: f?.enabled !== false }))
    .filter((f) => /^https?:\/\/\S+$/.test(f.url))
    .slice(0, 20);
}

// ---- Leitura dos sites ----------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'pt-BR,pt;q=0.9' }, signal: AbortSignal.timeout(20e3) });
  if (r.status === 403 && url.startsWith(PELANDO)) throw new Error(BLOCKED);
  if (!r.ok) throw new Error(`${new URL(url).hostname} respondeu ${r.status}`);
  return r.text();
}

const unescapeHtml = (s) =>
  s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#x2F;/g, '/').replace(/&amp;/g, '&');

// as props das ilhas Astro vêm serializadas como [0, valor] (simples) ou [1, lista]
function unAstro(v) {
  if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number') return v[0] === 1 ? (Array.isArray(v[1]) ? v[1].map(unAstro) : v[1]) : unAstro(v[1]);
  if (v && typeof v === 'object' && !Array.isArray(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unAstro(x)]));
  return v;
}

/** Lista das ofertas recentes do Pelando: [{ id: slug, url, title }]. */
export async function pelandoRecent() {
  const html = await get(`${PELANDO}/recentes`);
  const m = html.match(/<script[^>]*id="feed-schema"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error('O Pelando mudou a página de recentes (lista não encontrada)');
  const j = JSON.parse(m[1]);
  const parts = j.hasPart || j.mainEntity?.hasPart || j.mainEntity?.itemListElement || [];
  return parts
    .map((p) => ({ url: new URL(p.url || p.item?.url, PELANDO).href, title: p.name || p.item?.name || '' }))
    .filter((p) => /\/d\//.test(p.url))
    .map((p) => ({ ...p, id: `pelando:${p.url.split('/d/')[1].split(/[?#]/)[0]}` }));
}

/** Detalhes de uma oferta do Pelando (link original da loja, preço, cupom, foto, temperatura). */
export async function pelandoDeal(url) {
  const html = await get(url);
  for (const m of html.matchAll(/props="([^"]*)"/g)) {
    if (!m[1].includes('sourceUrl')) continue;
    try {
      const deal = unAstro(JSON.parse(unescapeHtml(m[1]))).deal;
      if (deal?.slug) return deal;
    } catch {
      /* outra ilha */
    }
  }
  throw new Error('Oferta sem dados legíveis');
}

const stripTags = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const brl = (n) => Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Itens de um feed RSS/Atom: [{ id, url, title, text, date }]. */
export async function rssItems(feedUrl) {
  const xml = await get(feedUrl);
  const items = [...xml.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/g)].map((m) => m[0]);
  const tag = (s, t) => {
    const r = s.match(new RegExp(`<${t}\\b[^>]*>([\\s\\S]*?)</${t}>`, 'i'));
    return r ? unescapeHtml(r[1].replace(/^<!\[CDATA\[|\]\]>$/g, '')).trim() : '';
  };
  return items.slice(0, 30).map((it) => {
    const link = tag(it, 'link') || (it.match(/<link[^>]*href="([^"]+)"/) || [])[1] || '';
    const title = stripTags(tag(it, 'title'));
    const body = stripTags(tag(it, 'description') || tag(it, 'content:encoded') || tag(it, 'summary') || tag(it, 'content'));
    const date = Date.parse(tag(it, 'pubDate') || tag(it, 'updated') || tag(it, 'published')) || Date.now();
    const guid = tag(it, 'guid') || tag(it, 'id') || link;
    return { id: `rss:${guid}`, url: link, title, text: [title, body.slice(0, 600)].filter(Boolean).join('\n\n'), date };
  });
}

// ---- Rodada -------------------------------------------------------------------------------------

const wordsOk = (c, text) => {
  const t = text.toLowerCase();
  if (c.blockWords.some((w) => t.includes(w))) return 'tem uma palavra bloqueada';
  if (c.keywords.length && !c.keywords.some((w) => t.includes(w))) return 'não tem nenhuma das palavras-chave';
  return null;
};

const storeOk = (c, name) => !c.stores.length || c.stores.some((s) => normStore(s) === normStore(name));
function normStore(s) {
  const n = String(s || '').toLowerCase();
  if (n.includes('mercado')) return 'ml';
  if (n.includes('magazine') || n.includes('magalu')) return 'magalu';
  if (n.includes('amazon')) return 'amazon';
  if (n.includes('shopee')) return 'shopee';
  return n;
}

function remember(id) {
  seen.add(id);
  if (seen.size > SEEN_MAX) seen = new Set([...seen].slice(-SEEN_MAX));
}

/** Envia o texto montado pelo mesmo caminho das mensagens dos grupos. */
async function ingest({ text, imageUrl, receivedAt, source, sourceUrl, extra = {} }) {
  const r = await processText({ text, receivedAt });
  if (r.action === 'ignored') return { status: 'ignored', reason: r.reason };
  const offer = { ...r.offer, sourceGroup: null, radar: source, radarUrl: sourceUrl, imageUrl: r.offer.imageUrl || imageUrl || null, ...extra };
  if (r.action === 'blocked') {
    addBlocked(offer, r.reason);
    return { status: 'blocked', reason: r.reason, store: offer.store };
  }
  if (!enqueue(offer)) return { status: 'ignored', reason: 'Já está na fila ou foi postada há pouco' };
  const q = getQueue().at(-1);
  return { status: q.approval === 'pending' ? 'pending' : 'queued', id: q.id, store: offer.store };
}

/** Uma rodada de busca. `dry` só lista o que encontraria, sem gravar nada. */
export async function runRadar({ manual = false } = {}) {
  if (radarState.running) return { error: 'Já está buscando' };
  const c = radarConfig();
  radarState.running = true;
  radarState.lastError = null;
  const results = [];
  let budget = c.maxPerRun;
  const note = (r) => {
    results.push({ ...r, at: Date.now() });
    radarState.totals.found++;
    if (radarState.totals[r.status] !== undefined) radarState.totals[r.status]++;
  };
  try {
    // Pelando
    if (c.pelando) {
      let list = [];
      try {
        list = (await pelandoRecent()).filter((d) => !seen.has(d.id));
      } catch (err) {
        // segue para os feeds RSS: uma fonte fora do ar não para as outras
        radarState.lastError = err.message;
        console.error('[radar]', err.message);
      }
      for (const d of list) {
        if (budget <= 0) break;
        // palavra bloqueada no título: nem abre a página
        const pre = wordsOk(c, d.title);
        if (pre) {
          remember(d.id);
          note({ source: 'Pelando', title: d.title, url: d.url, status: 'ignored', reason: `Título ${pre}` });
          continue;
        }
        await sleep(results.length ? PAUSE_MS : 0);
        let deal;
        try {
          deal = await pelandoDeal(d.url);
        } catch (err) {
          note({ source: 'Pelando', title: d.title, url: d.url, status: 'ignored', reason: err.message });
          remember(d.id);
          continue;
        }
        remember(d.id);
        const base = { source: 'Pelando', title: deal.title, url: d.url, price: deal.price, store: deal.store?.name, temperature: deal.temperature, image: pickImage(deal) };
        if (deal.status && deal.status !== 'active') {
          note({ ...base, status: 'ignored', reason: 'Oferta encerrada no site' });
          continue;
        }
        if (!deal.sourceUrl) {
          note({ ...base, status: 'ignored', reason: 'Sem link da loja' });
          continue;
        }
        if (!storeOk(c, deal.store?.name)) {
          note({ ...base, status: 'ignored', reason: `Loja fora da lista (${deal.store?.name || '?'})` });
          continue;
        }
        if ((deal.temperature || 0) < c.minTemperature) {
          note({ ...base, status: 'ignored', reason: `Temperatura ${deal.temperature}° abaixo de ${c.minTemperature}°` });
          continue;
        }
        const words = wordsOk(c, `${deal.title} ${stripTags(deal.shortDescription)}`);
        if (words) {
          note({ ...base, status: 'ignored', reason: `Oferta ${words}` });
          continue;
        }
        budget--;
        const text = [
          deal.title,
          '',
          deal.price ? `Por R$ ${brl(deal.price)}` : '',
          deal.couponCode ? `Cupom: ${deal.couponCode}` : '',
          deal.sourceUrl,
        ]
          .filter((l, i) => l || i === 1)
          .join('\n');
        const r = await ingest({ text, imageUrl: pickImage(deal), receivedAt: Date.parse(deal.firstApprovedAt || deal.createdAt) || Date.now(), source: 'Pelando', sourceUrl: d.url, extra: { radarHeat: deal.temperature } });
        note({ ...base, ...r });
      }
    }
    // feeds RSS
    for (const f of c.rss.filter((x) => x.enabled)) {
      if (budget <= 0) break;
      let items = [];
      try {
        items = (await rssItems(f.url)).filter((i) => !seen.has(i.id));
      } catch (err) {
        note({ source: f.name || 'RSS', title: f.url, url: f.url, status: 'ignored', reason: err.message });
        continue;
      }
      for (const it of items) {
        if (budget <= 0) break;
        remember(it.id);
        const words = wordsOk(c, it.text);
        const base = { source: f.name || 'RSS', title: it.title, url: it.url };
        if (words) {
          note({ ...base, status: 'ignored', reason: `Oferta ${words}` });
          continue;
        }
        const text = /https?:\/\//.test(it.text) ? it.text : `${it.text}\n${it.url}`;
        budget--;
        const r = await ingest({ text, receivedAt: it.date, source: f.name || 'RSS', sourceUrl: it.url });
        note({ ...base, ...r });
      }
    }
  } catch (err) {
    radarState.lastError = err.message;
    console.error('[radar]', err.message);
  } finally {
    radarState.running = false;
    radarState.lastRun = Date.now();
    radarState.results = [...results.reverse(), ...radarState.results].slice(0, 120);
    kvSet('radar:seen', [...seen]);
    kvSet('radar:state', { lastRun: radarState.lastRun, results: radarState.results, totals: radarState.totals });
  }
  const added = results.filter((r) => r.status === 'queued' || r.status === 'pending').length;
  if (added || manual || radarState.lastError) {
    emit(
      'radar.run',
      radarState.lastError ? `Radar: erro ao buscar (${radarState.lastError})` : `Radar: ${results.length} vistas, ${added} para a fila`,
      { found: results.length, added, error: radarState.lastError },
      radarState.lastError ? 'warn' : 'info',
    );
  }
  return { ok: !radarState.lastError, results, error: radarState.lastError };
}

function pickImage(deal) {
  const set = Array.isArray(deal.imageSrcset) ? [...deal.imageSrcset].sort((a, b) => (b.width || 0) - (a.width || 0)) : [];
  return set[0]?.url || deal.imageUrl || null;
}

export function radarView() {
  return { config: radarConfig(), state: { ...radarState, seen: seen.size } };
}
