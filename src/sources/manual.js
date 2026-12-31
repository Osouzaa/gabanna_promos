// Links colados manualmente (Mercado Livre, Shein, Amazon, Shopee ou qualquer loja).
// Tenta preencher título, preço e imagem lendo a página do produto.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { saveMedia } from '../media.js';

import { enqueue, addBlocked } from '../db.js';
import { affiliateProblem } from '../affiliate.js';
import { shopeeShortLink } from './shopee.js';
import { toMyMlLink, resolvePage, isSocial, featuredProduct, extractItemId } from './mercadolivre.js';
import { geradorStatus, generateMeliLink } from './mlgerador.js';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

export function detectStore(url) {
  const h = new URL(url).hostname;
  if (/mercadoli[vb]re|meli\.la|mlstatic/.test(h)) return 'Mercado Livre';
  if (/shopee|shp\.ee/.test(h)) return 'Shopee';
  if (/shein/.test(h)) return 'Shein';
  if (/amazon|amzn/.test(h)) return 'Amazon';
  if (/magazineluiza|magazinevoce|magalu/.test(h)) return 'Magalu';
  return 'Loja';
}

/** Coloca sua tag de afiliado em links da Amazon. */
function applyAmazonTag(url) {
  const tag = config.amazon.tag;
  if (!tag) return url;
  const u = new URL(url);
  if (!/amazon\./.test(u.hostname)) return url; // links amzn.to já vêm com a tag de quem gerou
  u.searchParams.set('tag', tag);
  return u.toString();
}

/** Nome da sua loja Parceiro Magalu como aparece no link (ex.: "magazinegabanna"). */
export function magaluStoreId(v = config.magalu?.store) {
  const id = String(v || '').trim().toLowerCase().replace(/^https?:\/\/[^/]+\//, '').replace(/\/.*$/, '').replace(/[^a-z0-9_-]/g, '');
  if (!id) return '';
  return id.startsWith('magazine') ? id : `magazine${id}`;
}

/**
 * Magalu: troca qualquer link de produto (magazineluiza.com.br ou a loja de outro parceiro em
 * magazinevoce.com.br) pelo link da SUA loja Parceiro Magalu. Retorna null se não der.
 */
export function toMagaluLink(url) {
  const id = magaluStoreId();
  if (!id) return null;
  const u = new URL(url);
  let p = u.pathname;
  if (/(^|\.)magazinevoce\.com\.br$/.test(u.hostname)) p = p.replace(/^\/[^/]+/, '');
  else if (!/(^|\.)magazineluiza\.com\.br$/.test(u.hostname)) return null;
  if (!/\/p\/[^/]+/.test(p)) return null;
  return `https://www.magazinevoce.com.br/${id}${p}`;
}

const isShopeeProduct = (u) => /-i\.\d+\.\d+|^\/product\/\d+\/\d+|^\/[^/]+\/\d{5,}\/\d{5,}/.test(u.pathname);

/**
 * Link de um aviso de cupom da Shopee ou da Magalu, já seu: { link, product }. `product` = o link do
 * grupo abre um produto. Página que não dá para usar (login, captcha) vira a página inicial da loja.
 */
export async function couponPageLink(url, store) {
  if (store === 'Magalu') {
    const id = magaluStoreId();
    const mine = id ? await convertOtherStore(url, store).catch(() => null) : null;
    return { link: mine || (id ? `https://www.magazinevoce.com.br/${id}/` : ''), product: !!mine || /\/p\/[^/]+/.test(new URL(url).pathname), exact: !!mine };
  }
  if (store !== 'Shopee' || !config.shopee.appId || !config.shopee.secret) return { link: '', product: false, exact: false };
  const home = 'https://shopee.com.br/';
  let page = home;
  let product = false;
  try {
    const u = new URL((await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10e3) })).url);
    if (/(^|\.)shopee\.com\.br$/.test(u.hostname) && !/^\/(?:buyer|verify|user|login)\b/.test(u.pathname)) {
      page = u.origin + u.pathname;
      product = isShopeeProduct(u);
    }
  } catch (err) {
    console.error('[cupom] não abri o link da Shopee:', err.message);
  }
  for (const target of new Set([page, home])) {
    try {
      return { link: await shopeeShortLink(target), product, exact: target !== home };
    } catch (err) {
      console.error('[cupom] link da Shopee:', err.message);
    }
  }
  return { link: '', product, exact: false };
}

/**
 * Converte link de outra loja (vindo de outro afiliado) para o seu. Retorna null se não der.
 * Amazon: troca a tag. Shopee: gera link curto pela API (precisa das credenciais).
 */
export async function convertOtherStore(url, store) {
  if (store === 'Amazon' && config.amazon.tag) {
    const final = /amzn\./.test(new URL(url).hostname) ? (await fetch(url, { headers: { 'User-Agent': UA } })).url : url;
    const u = new URL(final);
    const asin = u.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i)?.[1];
    if (!asin) return null;
    return `${u.origin}/dp/${asin}?tag=${encodeURIComponent(config.amazon.tag)}`;
  }
  if (store === 'Shopee' && config.shopee.appId && config.shopee.secret) {
    const final = (await fetch(url, { headers: { 'User-Agent': UA } })).url;
    const clean = new URL(final);
    return shopeeShortLink(clean.origin + clean.pathname);
  }
  if (store === 'Magalu' && magaluStoreId()) {
    // link curto (divulgador, magalu.lu...): segue até a página do produto
    const host = new URL(url).hostname;
    const final = /magazineluiza\.com\.br|magazinevoce\.com\.br/.test(host) ? url : (await fetch(url, { headers: { 'User-Agent': UA } })).url;
    return toMagaluLink(final);
  }
  return null;
}

function meta(html, name) {
  const re = new RegExp(
    `<meta[^>]+(?:property|name|itemprop)=["']${name}["'][^>]*content=["']([^"']+)["']|<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name|itemprop)=["']${name}["']`,
    'i',
  );
  const m = html.match(re);
  return m ? decode(m[1] || m[2]) : null;
}

function decode(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

async function scrape(url) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'pt-BR' }, redirect: 'follow' });
    const html = await res.text();
    const price = meta(html, 'product:price:amount') || meta(html, 'price');
    return {
      finalUrl: res.url,
      title: meta(html, 'og:title'),
      imageUrl: meta(html, 'og:image'),
      price: price ? Number(price.replace(',', '.')) : null,
    };
  } catch {
    return {};
  }
}

/**
 * Mercado Livre: dados do produto a partir de qualquer link (meli.la, vitrine ou produto).
 * A página do produto o ML não deixa ler; a vitrine do afiliado (onde o meli.la abre) sim,
 * e ela traz título, foto, preço, preço antigo, desconto, parcelas e preço com cupom.
 * Para link direto de produto, gera o SEU meli.la pelo gerador e lê a vitrine dele.
 */
export async function mlLinkInfo(url) {
  const conv = await toMyMlLink(url); // acha o produto (e segue meli.la de outros afiliados)
  if (!conv) return null;
  let short = null;
  if (geradorStatus().configured) {
    try {
      short = (await generateMeliLink(conv.link)).short;
    } catch (err) {
      console.error('[manual] gerador falhou, usando link padrão:', err.message);
    }
  }
  // página para ler os dados: a vitrine do link colado, ou a do seu meli.la
  const page = /meli\.la|\/social\//i.test(url) ? url : short;
  let d = {};
  if (page) {
    try {
      const { final, html } = await resolvePage(page);
      if (isSocial(final)) {
        const h = html ?? (await (await fetch(final, { headers: { 'User-Agent': UA, 'Accept-Language': 'pt-BR' } })).text());
        const f = featuredProduct(h);
        // só usa os dados se for o mesmo produto do link
        if (f && extractItemId(f.url) === conv.itemId) d = f;
      }
    } catch (err) {
      console.error('[manual] não leu a vitrine:', err.message);
    }
  }
  const discount = d.discount ?? (d.price && d.oldPrice ? Math.round((1 - d.price / d.oldPrice) * 100) : null);
  return {
    store: 'Mercado Livre',
    itemId: conv.itemId,
    link: short || conv.link,
    linkType: short ? 'meli' : 'padrao',
    title: d.title || conv.title || null,
    image: d.image || conv.image || null,
    price: d.price ?? conv.price ?? null,
    oldPrice: d.oldPrice ?? null,
    discount,
    installments: d.installments ?? null,
    couponPrice: d.couponPrice ?? null,
  };
}

/** Dados de um link para preencher o formulário do painel ("Buscar dados"). */
export async function linkInfo(url) {
  const store = detectStore(url);
  if (store === 'Mercado Livre') {
    const r = await mlLinkInfo(url);
    if (!r) throw new Error('Não achei um produto do Mercado Livre nesse link');
    return r;
  }
  const info = await scrape(url);
  return { store: info.finalUrl ? detectStore(info.finalUrl) : store, link: url, title: info.title || null, image: info.imageUrl || null, price: info.price ?? null };
}

/**
 * Adiciona um link na fila. Campos preenchidos no painel valem mais do que o lido da página.
 * input = { link, title?, price?, oldPrice?, coupon?, imageUrl?, imageData? }
 */
export async function addManual(input, { dryRun = false, flags = {} } = {}) {
  let link = input.link.trim();
  let store = detectStore(link);
  let info = {};
  let ml = null;

  if (store === 'Loja') {
    // encurtador (bit.ly, a.co...): vale a loja onde ele abre
    info = await scrape(link);
    const opened = info.finalUrl ? detectStore(info.finalUrl) : 'Loja';
    if (opened !== 'Loja') {
      store = opened;
      link = info.finalUrl;
    }
  }
  if (store === 'Mercado Livre') {
    ml = await mlLinkInfo(link).catch((err) => {
      console.error('[manual] ML:', err.message);
      return null;
    });
    if (ml) {
      link = ml.link;
      info = { title: ml.title, imageUrl: ml.image, price: ml.price };
    }
  } else if (!info.finalUrl) {
    info = await scrape(link);
  }
  if (['Amazon', 'Magalu', 'Shopee'].includes(store)) {
    // também o link curto (amzn.to, s.shopee...), que pode ser de outra pessoa
    const mine = await convertOtherStore(link, store).catch((err) => {
      console.error(`[manual] ${store}:`, err.message);
      return null;
    });
    link = mine || (store === 'Amazon' ? applyAmazonTag(link) : link);
  }

  // Foto: arquivo enviado pelo painel > endereço colado > a que o robô achou na página.
  let imagePath = null;
  const m = String(input.imageData || '').match(/^data:image\/(png|jpe?g|webp);base64,(.+)$/);
  if (m && !dryRun) {
    imagePath = await saveMedia(`manual-${crypto.randomUUID()}`, Buffer.from(m[2], 'base64'));
  }
  const imageUrl = /^https?:\/\//.test(input.imageUrl || '') ? input.imageUrl.trim() : info.imageUrl || null;

  const price = num(input.price) ?? info.price ?? null;
  const oldPrice = num(input.oldPrice) ?? ml?.oldPrice ?? null;
  const discount = price && oldPrice && oldPrice > price ? Math.round((1 - price / oldPrice) * 100) : null;

  const offer = {
    key: ml?.itemId ? `ml:${ml.itemId}` : `link:${link}`, // mesmo produto copiado de grupo não repete
    store,
    title: input.title?.trim() || info.title || 'Oferta imperdível',
    price,
    oldPrice,
    discount,
    installments: ml?.installments ?? null,
    couponPrice: ml?.couponPrice ?? null,
    coupon: input.coupon?.trim() || null,
    imagePath,
    imageUrl,
    link,
    linkType: ml?.linkType,
    score: 0,
    manual: true,
    scheduledAt: input.scheduledAt || undefined,
    // webhook: { webhook: nome do endpoint, skipApproval, forceApproval }
    ...flags,
  };
  // sem a sua identificação não entra na fila: fica em Barradas, para você conferir
  const problem = affiliateProblem(offer);
  if (dryRun) return { ok: true, offer, problem: problem?.reason || null };
  if (problem) {
    addBlocked({ ...offer, affiliateUrls: problem.urls }, problem.reason);
    return { ok: false, blocked: true, reason: problem.reason, offer };
  }
  const ok = enqueue(offer);
  if (!ok && imagePath) fs.rm(imagePath, { force: true }, () => {}); // repetida: não guarda a foto
  return { ok, offer };
}

function num(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(String(v).replace(/[^\d,.]/g, '').replace(/\.(?=\d{3})/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}
