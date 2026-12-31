// Mercado Livre: troca o link de afiliado de outra pessoa pelo seu.
//
// Como funciona: você gera UM link no portal de afiliados (Ferramentas > Gerador de link)
// e coloca em config.mercadolivre.myLink. O robô abre esse link, vê para qual endereço ele
// redireciona e guarda os parâmetros de rastreio (os que identificam você). Depois aplica
// esses mesmos parâmetros em qualquer produto.
import { config } from '../config.js';
import { geradorStatus, generatedParams } from './mlgerador.js';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

// Parâmetros que dependem do produto/página e não devem ser copiados.
// "ref" é um código da página do seu perfil (/social/...), não vale para outros produtos.
const PRODUCT_PARAMS = new Set(['searchVariation', 'position', 'search_layout', 'type', 'tracking_id', 'variation', 'pdp_filters', 'ref']);

export const ml = { params: null, sampleFinalUrl: null, error: null };

/** Os parâmetros que identificam você: do link de exemplo ou, sem ele, do último meli.la gerado. */
export const myMlParams = () => ml.params || generatedParams();

export const isMlUrl = (url) => /(^|\.)(mercadoli[vb]re\.com(\.br)?|meli\.la)$/i.test(safeHost(url));

function safeHost(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/**
 * O ML às vezes manda robôs para /gz/account-verification?go=<link real>.
 * O link real (com os parâmetros de afiliado) vem no "go".
 */
function unwrapGo(url) {
  try {
    const u = new URL(url);
    const go = u.searchParams.get('go');
    if (go && /^https?:\/\//.test(go) && isMlUrl(go)) return unwrapGo(go);
  } catch {}
  return url;
}

export const isSocial = (url) => /\/social\//i.test(url);
const isDirectProduct = (url) => isMlUrl(url) && !isSocial(url) && !!extractItemId(url) && !/\/sec\/|meli\.la/i.test(url);

/**
 * Segue redirecionamentos até a página final. Retorna { final, html }.
 * html só vem quando a página foi baixada.
 */
export async function resolvePage(url, depth = 0) {
  // Link direto de produto não precisa abrir (mais rápido e evita bloqueio).
  if (isDirectProduct(url)) return { final: unwrapGo(url), html: null };
  const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'pt-BR' }, redirect: 'follow' });
  const final = unwrapGo(res.url);
  if (final !== res.url) return resolvePage(final, depth + 1);
  const html = await res.text();
  // redirecionamento por meta refresh/JS só em páginas pequenas (páginas grandes são o site de verdade)
  if (depth < 2 && html.length < 20000) {
    const m =
      html.match(/<meta[^>]+http-equiv=["']refresh["'][^>]+url=([^"'>]+)/i) ||
      html.match(/window\.location(?:\.href)?\s*=\s*["']([^"']+)["']/i);
    if (m) return resolvePage(new URL(m[1].replace(/&amp;/g, '&'), final).toString(), depth + 1);
  }
  return { final, html };
}

export async function resolveUrl(url) {
  return (await resolvePage(url)).final;
}

const decodeHtml = (s) =>
  s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
// tira acentos ANTES de separar as palavras ("lençol" → "lencol", não "lenc ol")
const norm = (s) => decodeHtml(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

function metaContent(html, prop) {
  const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']*)["']`, 'i'));
  return m ? decodeHtml(m[1]) : null;
}

/**
 * Links meli.la de afiliados abrem a vitrine do afiliado (/social/...) com UM produto em
 * destaque e várias recomendações (que mudam a cada visita). O destaque é:
 *  1) o produto cujo título é o og:title da página ("Título - R$ 5.499");
 *  2) senão, o primeiro card da lista ("polycards");
 *  3) senão (página em outro formato), o link de produto que mais se repete.
 * Retorna { url, title, image, price } ou null.
 */
// ---- Comparar títulos ----------------------------------------------------------------
const STOP = new Set(['de', 'da', 'do', 'das', 'dos', 'com', 'para', 'e', 'em', 'a', 'o', 'cor', 'kit', 'novo', 'original']);
const tokens = (s) => norm(String(s || '').replace(/-/g, ' ')).split(' ').filter((t) => t && !STOP.has(t));
const numbers = (toks) => toks.filter((t) => /^\d+$/.test(t));

/** 0 a 1: quanto do título `hint` aparece em `other`. */
export function titleScore(hint, other) {
  const a = tokens(hint);
  if (!a.length) return 0;
  const b = new Set(tokens(other));
  return a.filter((t) => b.has(t)).length / a.length;
}

/**
 * O produto encontrado confere com o título da mensagem? Falha quando os números do título
 * (modelo, GB, polegadas...) não aparecem no produto e ele tem outros números, ex.:
 * "iPhone 18 PRO 256 GB" × "apple-iphone-15-128-gb" — ou quando quase nada bate.
 */
export function productMatches(hint, productText) {
  if (!hint || !productText) return true; // sem como conferir
  // o nome do produto aparece quase todo na mensagem (mesmo que a 1ª linha seja só a chamada)
  if (tokens(productText).length >= 2 && titleScore(productText, hint) >= 0.5) return true;
  // números de PREÇO não são modelo: "64 CONTO", "R$ 64", "por 64 reais", "64,90"
  const cleanHint = String(hint)
    .replace(/R\$\s*[\d.,]+/gi, ' ')
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:contos?|reais|real|pila|pilas|conto)\b/gi, ' ')
    .replace(/\bpor\s+\d+(?:[.,]\d+)?/gi, ' ')
    .replace(/\b\d+,\d{2}\b/g, ' ');
  if (!tokens(cleanHint).length) return true;
  hint = cleanHint;
  const h = tokens(hint);
  const p = tokens(productText);
  const hn = numbers(h);
  const pn = new Set(numbers(p));
  if (hn.length && pn.size && !hn.some((n) => pn.has(n))) return false;
  return titleScore(hint, productText) >= 0.25;
}

/** Texto do produto a partir do endereço: ".../apple-iphone-15-128-gb-preto/p/MLB..." */
export function slugText(url) {
  try {
    // ".../nome-do-produto/p/MLB123" ou "/MLB-123-nome-do-produto-_JM"
    const parts = new URL(url).pathname.split('/').filter(Boolean).map((p) => p.replace(/^MLB-?\d+-?/i, '').replace(/-?_JM$/i, ''));
    return parts.find((p) => /[a-z]/i.test(p) && p.includes('-')) || '';
  } catch {
    return '';
  }
}

export function featuredProduct(html, hint = '') {
  const text = html.replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/&amp;/g, '&');
  const ogTitle = metaContent(html, 'og:title') || '';
  const priceMatch = ogTitle.match(/\s-\s(R\$\s*[\d.,]+)\s*$/);
  const title = ogTitle.replace(/\s-\sR\$\s*[\d.,]+\s*$/, '').trim() || null;
  const info = {
    title,
    // "-F" é a versão grande da foto (1200 px); o og:image vem na miniatura de 250 px
    image: metaContent(html, 'og:image')?.replace(/(mlstatic\.com\/D_.+)-[A-Z](\.(?:webp|jpg))$/, '$1-F$2') || null,
    price: priceMatch ? Number(priceMatch[1].replace(/[^\d,]/g, '').replace(',', '.')) : null,
  };

  // cards: "metadata":{"id":"MLB...","product_id":"MLB...",...,"url":"www.mercadolivre.com.br/.../p/MLB..."}
  const cards = [];
  const starts = [...text.matchAll(/"metadata":\{"id":"(MLB\d+)"[^{}]*?"url":"([^"]+)"/g)];
  for (const [i, m] of starts.entries()) {
    const block = text.slice(m.index, starts[i + 1]?.index ?? m.index + 9000); // só este card
    const t = block.match(/"title":\{"text":"([^"]+)"/)?.[1] || '';
    const url = 'https://' + m[2].replace(/^https?:\/\//, '').split(/[?#]/)[0];
    if (extractItemId(url)) cards.push({ url, title: t, details: cardDetails(block) });
  }
  if (cards.length) {
    const want = title ? norm(title) : '';
    const byTitle = want && cards.find((c) => c.title && (norm(c.title) === want || want.startsWith(norm(c.title)) || norm(c.title).startsWith(want)));
    if (byTitle) {
      const d = byTitle.details;
      return {
        ...d,
        title: info.title || byTitle.title,
        image: info.image || d.image, // og:image é a foto grande do destaque
        price: d.price ?? info.price,
        url: byTitle.url,
      };
    }
    // sem igual exato: o card mais parecido com o título da vitrine e da mensagem do grupo
    const ref = [title, hint].filter(Boolean);
    const scored = cards
      .map((c, i) => ({ c, i, s: Math.max(0, ...ref.map((r) => titleScore(r, `${c.title} ${slugText(c.url)}`))) }))
      .sort((a, b) => b.s - a.s || a.i - b.i);
    const best = scored[0].s > 0 ? scored[0].c : cards[0];
    // não é garantido que seja o destaque da vitrine: não usa foto/título/preço dela
    return { title: null, image: null, price: null, url: best.url };
  }

  const url = mostRepeatedProduct(text);
  return url ? { ...info, url } : null;
}

/**
 * Preço, preço antigo, desconto, parcelamento e preço com cupom de um card da vitrine:
 * "price":{"previous_price":{"value":7999},"current_price":{"value":5499},"discount_pct":31,
 *          "installments":{"text":"10x {price} sem juros","no_interest":true,"values":[{..."value":549.9}]}}
 * "promotions":[{"type":"coupon","text":"{1} com Cupom","values":[{..."value":5099}]}]
 */
function cardDetails(block) {
  const num = (re) => {
    const m = block.match(re);
    return m ? Number(m[1]) : null;
  };
  const price = num(/"current_price":\{"value":([\d.]+)/);
  const oldPrice = num(/"previous_price":\{"value":([\d.]+)/);
  const discount = num(/"discount_pct":(\d+)/);
  const inst = block.match(/"installments":\{"text":"(\d+)x[^"]*","no_interest":(true|false)[^\]]*?"value":([\d.]+)/);
  const couponPrice = num(/"type":"coupon"[^\]]*?"value":([\d.]+)/);
  const pic = block.match(/"pictures":\{"pictures":\[\{"id":"([\w-]+)"/)?.[1];
  return {
    price,
    oldPrice: oldPrice && price && oldPrice > price ? oldPrice : null,
    discount: discount || null,
    installments: inst ? { count: Number(inst[1]), value: Number(inst[3]), noInterest: inst[2] === 'true' } : null,
    couponPrice,
    image: pic ? `https://http2.mlstatic.com/D_NQ_NP_${pic}-F.webp` : null,
  };
}

/** Formato antigo: o produto que mais se repete na página (empate: o primeiro). */
function mostRepeatedProduct(text) {
  const re = /https:\/\/(?:produto\.mercadolivre\.com\.br\/MLB-\d{6,}[^"'\s<>?#\\]*|www\.mercadolivre\.com\.br\/[^"'\s<>?#\\]*\/p\/MLB\d{6,})/gi;
  const found = new Map(); // itemId -> { url, count }
  for (const [url] of text.matchAll(re)) {
    const id = extractItemId(url);
    const f = found.get(id) || { url, count: 0 };
    f.count++;
    found.set(id, f);
  }
  let best = null;
  for (const f of found.values()) if (!best || f.count > best.count) best = f;
  return best?.url || null;
}

/**
 * Foto do produto lida na vitrine que o seu meli.la abre (a página do produto o ML não deixa ler).
 * Só devolve se o destaque for o mesmo produto.
 */
export async function productPhoto(link, itemId) {
  const { final, html } = await resolvePage(link);
  if (!html || !isSocial(final)) return null;
  const f = featuredProduct(html);
  return f && extractItemId(f.url) === itemId ? f.image : null;
}

/** Ex.: MLB-1234567890 ou /p/MLB12345 → "MLB1234567890" */
export function extractItemId(url) {
  // MLB123... (anúncio) ou MLBU123... (página de produto do catálogo novo, /up/MLBU...)
  const m = url.match(/MLB(U?)-?(\d{6,})/i);
  return m ? `MLB${m[1].toUpperCase()}${m[2]}` : null;
}

export async function learnMyParams() {
  ml.params = null;
  ml.error = null;
  const link = config.mercadolivre.myLink;
  if (!link) {
    ml.error = 'Coloque um link seu do Mercado Livre em mercadolivre.myLink';
    return null;
  }
  try {
    const final = await resolveUrl(link);
    ml.sampleFinalUrl = final;
    const params = [...new URL(final).searchParams].filter(([k]) => !PRODUCT_PARAMS.has(k));
    if (!params.some(([k]) => /^matt_/i.test(k))) {
      ml.error = 'Não achei sua identificação de afiliado (matt_...) no link. Veja o painel.';
      console.log('[ml] link final:', final);
      return null;
    }
    ml.params = params;
    console.log('[ml] parâmetros de afiliado aprendidos:', params.map(([k]) => k).join(', '));
    return params;
  } catch (err) {
    ml.error = `Falhou abrir seu link: ${err.message}`;
    return null;
  }
}

/**
 * Converte qualquer link do Mercado Livre (de outro afiliado ou não) para o seu.
 * `hint` = título da oferta na mensagem; se o produto encontrado não conferir, retorna
 * { mismatch: true, ... } para quem chamou decidir não postar.
 */
export async function toMyMlLink(url, { hint = '' } = {}) {
  // Com o gerador do portal configurado, o link final (meli.la) é gerado na hora de postar;
  // aqui só precisamos achar o produto. Sem ele, usa os parâmetros aprendidos do seu link.
  const params = myMlParams();
  if (!params && !geradorStatus().configured) return null;
  let { final, html } = await resolvePage(url);
  if (!isMlUrl(final)) return null;
  let featured = null;
  if (isSocial(final) || !extractItemId(final)) {
    // vitrine de afiliado ou página sem produto: procura o produto em destaque
    if (!html) html = await (await fetch(final, { headers: { 'User-Agent': UA, 'Accept-Language': 'pt-BR' } })).text();
    featured = featuredProduct(html, hint);
    if (!featured) return null;
    final = featured.url;
  }
  const itemId = extractItemId(final);
  if (!itemId) return null; // não é página de produto
  const u = new URL(final);
  const clean = new URL(u.origin + u.pathname);
  for (const [k, v] of params || []) clean.searchParams.set(k, v);
  // título/foto/preço da vitrine, quando veio de uma (servem para o card)
  const productText = slugText(final); // o produto escolhido, pelo nome no endereço
  // só confere quando o produto foi escolhido numa vitrine (meli.la de outro afiliado);
  // link direto de produto já é o produto certo
  const mismatch = !!featured && !productMatches(hint, productText);
  return { link: clean.toString(), itemId, title: featured?.title || null, image: featured?.image || null, price: featured?.price || null, mismatch, productText };
}
