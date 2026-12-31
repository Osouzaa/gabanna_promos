// Gerador de links oficial do Portal de Afiliados do ML (o mesmo botão "Gerar" do portal).
//
// Usa o pedido que você capturou no navegador ("Copiar como cURL") e salvou em
// data/ml-gerador.txt. Esse arquivo tem o LOGIN da conta: não compartilhe.
// Gera o meli.la de verdade, que abre o seu perfil e mostra "Indicado por".
//
// Se a sessão expirar, capture de novo e salve por cima do arquivo: o robô relê sozinho.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../paths.js';
import { config } from '../config.js';
import { extractItemId } from './mercadolivre.js';
import { kvGet, kvSet, persistFile, restoreFile, isReady } from '../store.js';

const FILE = path.join(DATA_DIR, 'ml-gerador.txt');
const CACHE_FILE = path.join(DATA_DIR, 'ml-links.json');
const MIN_GAP_MS = 6000; // no máximo 1 link a cada 6 s, como uma pessoa usando o portal
const CACHE_DAYS = 30;
// cabeçalhos que não precisam ser repetidos
const SKIP = new Set(['traceparent', 'priority', 'content-length', 'cookie']);

export const gerador = { ok: false, tag: null, error: null, lastAt: null, generated: 0, fallbacks: 0, fileTime: null };

let req = null; // { url, headers, tag }
let lastCall = 0;
let chain = Promise.resolve(); // um pedido por vez
const cache = {};

/** Ao ligar: traz do banco o login do gerador e os links já gerados (o disco da hospedagem some a cada deploy). */
export async function initGerador() {
  await restoreFile(FILE);
  const saved = (await kvGet('ml:links')) || (fs.existsSync(CACHE_FILE) ? JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) : {});
  Object.assign(cache, saved);
}

/** Lê o "Copiar como cURL (bash)". */
export function parseCurl(text) {
  const t = text.replace(/\\\r?\n/g, ' ');
  const quoted = (re) => [...t.matchAll(re)].map((m) => m[1]);
  const url = quoted(/(?:--url\s+|curl\s+)'(https:[^']+)'/g)[0];
  const headers = {};
  for (const h of quoted(/(?:-H|--header)\s+'([^']*)'/g)) {
    const i = h.indexOf(':');
    if (i > 0) headers[h.slice(0, i).trim().toLowerCase()] = h.slice(i + 1).trim();
  }
  const cookie = quoted(/(?:-b|--cookie)\s+'([^']*)'/g)[0] || headers.cookie;
  const body = quoted(/--data(?:-raw|-binary)?\s+'([^']*)'/g)[0];
  let tag = null;
  try {
    tag = JSON.parse(body).tag || null;
  } catch {}
  return { url, headers, cookie, tag };
}

function load() {
  if (!fs.existsSync(FILE)) {
    req = null;
    Object.assign(gerador, { ok: false, tag: null, error: 'Gerador ainda não conectado', fileTime: null });
    return;
  }
  const mtime = fs.statSync(FILE).mtimeMs;
  if (gerador.fileTime === mtime) return; // arquivo não mudou desde a última leitura
  const p = parseCurl(fs.readFileSync(FILE, 'utf8'));
  gerador.fileTime = mtime;
  if (!p.url?.includes('/linkbuilder/createLink') || !p.cookie || !p.tag) {
    req = null;
    Object.assign(gerador, { ok: false, tag: p.tag, error: 'O arquivo não parece o "createLink" copiado como cURL (bash)' });
    return;
  }
  // Uma conta de afiliado pode ter várias etiquetas. Os links são sempre pedidos com a
  // etiqueta do config (mercadolivre.accountTag), não com a que estava selecionada na captura.
  // A trava de verdade fica em generateMeliLink: cada link gerado é conferido.
  const tag = config.mercadolivre.accountTag || p.tag;
  const account = decodeURIComponent((p.cookie.match(/(?:^|;\s*)orgnickp=([^;]+)/) || [])[1] || '') || null;
  const headers = {};
  for (const [k, v] of Object.entries(p.headers)) if (!SKIP.has(k) && !k.startsWith('sec-ch-')) headers[k] = v;
  headers.cookie = p.cookie;
  req = { url: p.url, headers, tag };
  Object.assign(gerador, { ok: true, tag, account, error: null });
  console.log(`[gerador] sessão carregada (conta ${account || '?'}, etiqueta ${tag})`);
}

function saveCache() {
  const cutoff = Date.now() - CACHE_DAYS * 86400e3;
  for (const [k, v] of Object.entries(cache)) if (v.at < cutoff) delete cache[k];
  if (isReady()) kvSet('ml:links', cache);
  else fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));
}

/** Endereço limpo do produto (sem os parâmetros de outro afiliado). */
function cleanProductUrl(url) {
  const u = new URL(url);
  return u.origin + u.pathname;
}

async function callApi(productUrl) {
  const wait = lastCall + MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
  const res = await fetch(req.url, {
    method: 'POST',
    headers: req.headers,
    body: JSON.stringify({ urls: [productUrl], tag: req.tag }),
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) {
    throw Object.assign(new Error('Sessão do portal expirou: capture o cURL de novo'), { expired: true });
  }
  if (!res.ok || !json) throw new Error(`Portal respondeu ${res.status}`);
  const item = json.urls?.[0];
  if (!item?.short_url) {
    const why = item?.message || item?.error;
    // resposta sobre o produto (pausado, fora do programa...): não é falha da sessão nem do portal
    throw Object.assign(new Error(why || 'Portal não devolveu o link'), { refused: !!why });
  }
  return item;
}

/**
 * Gera (ou reaproveita) o meli.la de um produto do ML.
 * Retorna { short, long, code, title } ou lança erro.
 */
export function generateMeliLink(productUrl) {
  const run = async () => {
    load();
    if (!req) throw new Error(gerador.error);
    const key = `${req.tag}:${extractItemId(productUrl) || cleanProductUrl(productUrl)}`;
    if (cache[key]) return cache[key];
    try {
      const item = await callApi(cleanProductUrl(productUrl));
      // confere que o link aponta mesmo para a conta certa antes de usar
      const want = (config.mercadolivre.accountTag || '').toLowerCase();
      if (want && !String(item.long_url || '').toLowerCase().includes(`matt_word=${want}`)) {
        const err = new Error(`A sessão capturada não tem a etiqueta ${config.mercadolivre.accountTag} (o portal gerou para ${item.tag || '?'}). Capture logada na conta dona dessa etiqueta`);
        gerador.ok = false;
        throw err;
      }
      const out = { short: item.short_url, long: item.long_url, code: item.regex || null, title: item.title || null, at: Date.now() };
      cache[key] = out;
      saveCache();
      Object.assign(gerador, { ok: true, error: null, lastAt: Date.now(), generated: gerador.generated + 1 });
      return out;
    } catch (err) {
      gerador.error = err.message;
      if (err.expired) gerador.ok = false;
      throw err;
    }
  };
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}

/** Esse meli.la foi gerado pela sua sessão? */
export const isGeneratedLink = (url) => Object.values(cache).some((c) => c.short === url);

/**
 * Sua identificação (matt_word, matt_tool...) lida do último link que o portal gerou para a sua
 * etiqueta. Serve para o link padrão quando o "Método antigo" não foi configurado.
 */
export function generatedParams() {
  const tag = config.mercadolivre.accountTag || gerador.tag;
  if (!tag) return null;
  const last = Object.entries(cache).filter(([k, v]) => k.startsWith(`${tag}:`) && v.long).sort((a, b) => b[1].at - a[1].at)[0];
  if (!last) return null;
  try {
    const params = [...new URL(last[1].long).searchParams].filter(([k]) => /^matt_/i.test(k) || k === 'forceInApp');
    return params.some(([k]) => /^matt_/i.test(k)) ? params : null;
  } catch {
    return null;
  }
}

export function geradorStatus() {
  load();
  return { ...gerador, configured: !!req };
}

/**
 * Salva o "Copiar como cURL (bash)" colado no painel. Confere antes de gravar para não
 * trocar uma sessão boa por um texto errado. Retorna o status novo ou lança erro.
 */
export function saveGeradorCurl(text) {
  const p = parseCurl(String(text || ''));
  if (!p.url?.includes('/linkbuilder/createLink')) throw new Error('Não é o pedido "createLink". Copie a linha createLink como cURL (bash).');
  if (!p.cookie) throw new Error('O cURL veio sem o cookie de login. Use "Copiar como cURL (bash)", não "cmd".');
  if (!p.tag) throw new Error('Não achei a etiqueta no pedido. Gere um link no portal e copie de novo.');
  fs.writeFileSync(FILE, String(text).trim() + '\n', { mode: 0o600 });
  persistFile(FILE);
  gerador.fileTime = null; // força reler
  Object.assign(gerador, { error: null, fallbacks: 0 });
  return geradorStatus();
}
