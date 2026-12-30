// Gera a imagem da oferta ("card"): foto do produto, selo da loja, % OFF, preço e cupom.
// Nome e descrição do produto ficam só na mensagem (o texto com o link continua na legenda, clicável).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { ROOT, DATA_DIR } from './paths.js';
import { couponSvg } from './coupon-card.js';

const W = 1080;
const H = 1080;
const PHOTO_H = 868; // altura da parte de cima (foto); textos começam abaixo
// moldura branca da foto: abaixo do selo da loja e encostando no selo de desconto (efeito adesivo)
const FRAME = { x: 36, y: 112, w: W - 72, h: PHOTO_H - 112 - 8 };
const CARD_DIR = path.join(DATA_DIR, 'cards');
fs.mkdirSync(CARD_DIR, { recursive: true });
// cards só existem durante um post; os que sobraram de uma execução anterior podem ir embora
for (const f of fs.readdirSync(CARD_DIR)) fs.rmSync(path.join(CARD_DIR, f), { force: true });

const FONT = "Inter, 'Segoe UI', 'DejaVu Sans', Arial, sans-serif";
const STORE_COLOR = { 'Mercado Livre': '#ffe600', Shopee: '#ee4d2d', Amazon: '#ff9900', Magalu: '#0086ff', Shein: '#ffffff' };
const STORE_INK = { 'Mercado Livre': '#2d3277', Shopee: '#ffffff', Amazon: '#131921', Magalu: '#ffffff', Shein: '#000000' };

const xml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const brl = (n) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
// tira emojis: o desenhista de SVG nem sempre tem fonte para eles
const noEmoji = (s) => String(s ?? '').replace(/[\p{Extended_Pictographic}️‍]/gu, '').replace(/\s+/g, ' ').trim();

/** Quebra o texto em até `max` linhas cabendo em `width` px (estimativa por caractere). */
function wrap(text, fontSize, width, max) {
  const perLine = Math.floor(width / (fontSize * 0.54));
  const words = noEmoji(text).split(' ');
  const lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length <= perLine) cur = (cur + ' ' + w).trim();
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > max) {
    lines.length = max;
    lines[max - 1] = lines[max - 1].replace(/\s*\S*$/, '') + '…';
  }
  return lines;
}

/** Lê "R$ 1.299,90" → 1299.9 */
export function parseBRL(s) {
  const m = String(s).match(/R\$\s*([\d.]+(?:,\d{1,2})?)/);
  if (!m) return null;
  const n = Number(m[1].replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
}

const MONEY = String.raw`R\$\s*[\d.]+(?:,\d{1,2})?`;
// parcela: "27x R$ 135", "em até 10x de R$ 59,90", "12 x de R$ 10"
const INSTALLMENT = new RegExp(String.raw`(\d{1,2})\s*x\s*(?:de\s*)?(${MONEY})(\s*sem\s*juros)?`, 'gi');

/** "R$ 150 OFF", "R$ 20 de desconto", "em compras acima de R$ 999": o valor não é preço de produto. */
export const isDiscountLine = (line) =>
  /R\$\s*[\d.,]+[\s*_~]*(?:de\s+)?(?:off\b|desconto)|\bacima\s+de\b|\bem\s+compras\b|\b(?:compra|valor)\s+m[ií]nim/i.test(line);

/**
 * Acha preço "de", "por" e parcelamento num texto de oferta copiada.
 * O valor da parcela nunca vira preço.
 */
export function pricesFromText(text) {
  const lines = String(text).split('\n').filter((l) => /R\$\s*\d/.test(l) && !/cupo[mn]/i.test(l) && !isDiscountLine(l));
  const joined = lines.join(' ');

  const inst = [...joined.matchAll(INSTALLMENT)][0];
  const installments = inst ? { count: Number(inst[1]), value: parseBRL(inst[2]), noInterest: !!inst[3] } : null;

  const clean = joined.replace(INSTALLMENT, ' '); // tira as parcelas antes de procurar os preços
  const vals = [...clean.matchAll(new RegExp(MONEY, 'g'))].map((m) => parseBRL(m[0])).filter(Boolean);
  if (!vals.length) return { price: null, oldPrice: null, installments };

  const por = clean.match(new RegExp(String.raw`\bpor\s*:?\s*(${MONEY})`, 'i'));
  const de = clean.match(new RegExp(String.raw`\bde\s*:?\s*(${MONEY})`, 'i'));
  const price = por ? parseBRL(por[1]) : vals.length > 1 ? Math.min(...vals) : vals[0];
  let oldPrice = de ? parseBRL(de[1]) : null;
  if (!oldPrice && !por && vals.length > 1) oldPrice = Math.max(...vals); // "R$ 599 R$ 251" sem rótulos
  return { price, oldPrice: oldPrice && oldPrice > price ? oldPrice : null, installments };
}

async function loadPhoto(src) {
  if (!src) return null;
  try {
    if (Buffer.isBuffer(src)) return src;
    if (/^https?:\/\//.test(src)) {
      const res = await fetch(src, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) return null;
      return Buffer.from(await res.arrayBuffer());
    }
    return fs.existsSync(src) ? fs.readFileSync(src) : null;
  } catch {
    return null;
  }
}

/**
 * Foto ocupando a moldura inteira, sem fundo desfocado:
 * - foto de loja com fundo branco: corta o branco em volta e amplia o produto até as bordas;
 * - foto com fundo (ambiente, banner): preenche a moldura inteira, cortando o que sobrar.
 * Cantos arredondados como a moldura.
 */
async function fillFrame(buf) {
  const { w, h } = FRAME;
  const base = await sharp(buf).rotate().flatten({ background: '#fff' }).png().toBuffer();
  const meta = await sharp(base).metadata();

  let trimmed = null;
  try {
    const t = await sharp(base).trim({ background: '#ffffff', threshold: 18 }).png().toBuffer({ resolveWithObject: true });
    // só conta como "fundo branco" se tirou uma borda de verdade
    if (t.info.width < meta.width * 0.97 || t.info.height < meta.height * 0.97) trimmed = t.data;
  } catch {}

  let img;
  if (trimmed) {
    const pad = 28; // respiro mínimo para o produto não encostar nos cantos arredondados
    const fg = await sharp(trimmed).resize(w - pad * 2, h - pad * 2, { fit: 'inside', kernel: 'lanczos3' }).png().toBuffer();
    const fm = await sharp(fg).metadata();
    img = sharp({ create: { width: w, height: h, channels: 3, background: '#ffffff' } })
      .composite([{ input: fg, left: Math.round((w - fm.width) / 2), top: Math.round((h - fm.height) / 2) }]);
  } else {
    img = sharp(base).resize(w, h, { fit: 'cover', position: 'attention', kernel: 'lanczos3' });
  }
  const mask = Buffer.from(`<svg width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="34"/></svg>`);
  const flat = await img.png().toBuffer();
  return sharp(flat).ensureAlpha().composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
}

/** Logo redonda com contorno caramelo (o fundo dela é escuro como o do card). */
async function brandLogo(L) {
  const circle = Buffer.from(`<svg width="${L}" height="${L}"><circle cx="${L / 2}" cy="${L / 2}" r="${L / 2}"/></svg>`);
  // contorno caramelo: o fundo da logo é escuro como o do card
  const ring = Buffer.from(`<svg width="${L}" height="${L}"><circle cx="${L / 2}" cy="${L / 2}" r="${L / 2 - 2}" fill="none" stroke="#d6a66b" stroke-width="4"/></svg>`);
  return sharp(await sharp(await sharp(fs.readFileSync(path.join(ROOT, 'public', 'logo.png'))).resize(L, L, { kernel: 'lanczos3' }).png().toBuffer())
    .composite([{ input: circle, blend: 'dest-in' }])
    .png()
    .toBuffer())
    .composite([{ input: ring }])
    .png()
    .toBuffer();
}

/** Os cupons de um post de cupom. O código que vale é o da oferta (pode ter sido editado no painel). */
export function couponsOf(offer) {
  const codes = offer.coupons?.length ? offer.coupons : [offer.coupon].filter(Boolean);
  return codes.map((code) => ({ code, benefit: offer.benefits?.find((b) => b.code === code)?.benefit || '' }));
}

/** Imagem do post de cupom (tíquete na cor da loja). Devolve o caminho do JPG. */
export async function renderCouponCard(offer) {
  const svg = couponSvg({ store: offer.store, title: offer.title, coupons: couponsOf(offer) }, STORE_COLOR[offer.store] || '#d6a66b', STORE_INK[offer.store] || '#2a150d');
  const L = 180;
  const out = path.join(CARD_DIR, `${offer.id || crypto.randomUUID()}.jpg`);
  await sharp(Buffer.from(svg))
    .composite([{ input: await brandLogo(L), left: W - L - 70, top: H - L - 34 }])
    .jpeg({ quality: 90, mozjpeg: true, chromaSubsampling: '4:4:4' })
    .toFile(out);
  return out;
}

/**
 * Desenha o card e devolve o caminho do JPG.
 * o = { id, title, store, price, oldPrice, discount, coupon, photo }
 */
export async function renderCard(o) {
  const price = o.price || null;
  const oldPrice = o.oldPrice && price && o.oldPrice > price ? o.oldPrice : null;
  const discount = o.discount || (oldPrice ? Math.round((1 - price / oldPrice) * 100) : null);
  const store = o.store || 'Oferta';

  const P = 64; // margem
  const parts = [];

  // selo da loja, em cima da foto
  const storeLabel = noEmoji(store).toUpperCase();
  const chipW = storeLabel.length * 17 + 48;
  parts.push(`<rect x="${P - 24}" y="40" width="${chipW}" height="56" rx="28" fill="${STORE_COLOR[store] || '#0f172a'}" stroke="rgba(0,0,0,.08)"/>
    <text x="${P - 24 + chipW / 2}" y="77" text-anchor="middle" font-family="${FONT}" font-size="24" font-weight="800" letter-spacing="1.5" fill="${STORE_INK[store] || '#fff'}">${xml(storeLabel)}</text>`);

  // selo de desconto, canto superior direito (desenhado por cima da foto, efeito adesivo)
  let badge = null;
  if (discount >= 5) {
    badge = (`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><g transform="translate(${W - 64 - 170}, 32)">
      <rect width="170" height="104" rx="26" fill="#d6a66b"/>
      <text x="85" y="62" text-anchor="middle" font-family="${FONT}" font-size="50" font-weight="800" fill="#3b1f14">-${discount}%</text>
      <text x="85" y="90" text-anchor="middle" font-family="${FONT}" font-size="20" font-weight="700" letter-spacing="3" fill="#5a3520">OFF</text></g></svg>`);
  }

  // preço e cupom (o nome e a descrição do produto ficam só na mensagem)
  const coupon = o.coupon ? noEmoji(o.coupon).toUpperCase().slice(0, 18) : null;
  const pos = oldPrice
    ? coupon ? { old: 914, price: 984, coupon: 1004 } : { old: 935, price: 1012 }
    : coupon ? { price: 950, coupon: 972 } : { price: 995 };
  if (oldPrice) {
    const de = `De ${brl(oldPrice)}`;
    parts.push(`<text x="${P}" y="${pos.old}" font-family="${FONT}" font-size="30" font-weight="500" fill="#c9a98a">${xml(de)}</text>
      <line x1="${P + 46}" y1="${pos.old - 10}" x2="${P + 46 + (de.length - 3) * 15}" y2="${pos.old - 10}" stroke="#c9a98a" stroke-width="3"/>`);
  }
  if (price) {
    parts.push(`<text x="${P}" y="${pos.price}" font-family="${FONT}" font-weight="800" fill="#f2e4d4"><tspan font-size="34" font-weight="600" fill="#d6a66b">Por</tspan><tspan dx="12" font-size="68">${xml(brl(price))}</tspan></text>`);
  }
  if (coupon) {
    const cw = coupon.length * 23 + 190;
    parts.push(`<rect x="${P}" y="${pos.coupon}" width="${cw}" height="56" rx="16" fill="rgba(214,166,107,.12)" stroke="#d6a66b" stroke-width="3" stroke-dasharray="12 8"/>
      <text x="${P + 24}" y="${pos.coupon + 39}" font-family="${FONT}" font-size="24" font-weight="600" fill="#d6a66b">CUPOM</text>
      <text x="${P + 132}" y="${pos.coupon + 40}" font-family="'Cascadia Code', Consolas, 'DejaVu Sans Mono', monospace" font-size="32" font-weight="700" letter-spacing="2" fill="#f2e4d4">${xml(coupon)}</text>`);
  }


  // Fundo Gabanna Promos: café com brilho caramelo, anéis e estrelinhas da logo ao fundo e
  // moldura branca para a foto (fotos do ML costumam ter fundo branco). A logo entra no
  // canto inferior direito como imagem (logo.png).
  const star = (x, y, s) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0-10 2.6-2.6 10 0 2.6 2.6 0 10-2.6 2.6-10 0-2.6-2.6Z"/>`;
  const rings = `<g fill="none" stroke="#d6a66b" opacity=".16"><circle cx="${W - 150}" cy="${H - 330}" r="250" stroke-width="3"/><circle cx="${W - 150}" cy="${H - 330}" r="168" stroke-width="2"/></g>
    <g fill="#d6a66b" opacity=".32">${star(W - 90, PHOTO_H - 60, 1.2)}${star(W - 395, H - 270, 1)}${star(W - 64, PHOTO_H + 30, 0.8)}</g>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4a2719"/><stop offset="1" stop-color="#2a150d"/></linearGradient>
      <radialGradient id="glowTop" cx=".5" cy="0" r=".75"><stop offset="0" stop-color="#d6a66b" stop-opacity=".30"/><stop offset="1" stop-color="#d6a66b" stop-opacity="0"/></radialGradient>
      <radialGradient id="glowLow" cx="0" cy="1" r=".7"><stop offset="0" stop-color="#d6a66b" stop-opacity=".14"/><stop offset="1" stop-color="#d6a66b" stop-opacity="0"/></radialGradient>
      <filter id="shadow" x="-10%" y="-10%" width="120%" height="130%"><feGaussianBlur in="SourceAlpha" stdDeviation="14"/><feOffset dy="12"/><feComponentTransfer><feFuncA type="linear" slope=".45"/></feComponentTransfer><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>
    </defs>
    <rect width="${W}" height="${H}" fill="url(#bg)"/>
    <rect width="${W}" height="${H}" fill="url(#glowTop)"/>
    <rect width="${W}" height="${H}" fill="url(#glowLow)"/>
    ${rings}
    <rect x="${FRAME.x}" y="${FRAME.y}" width="${FRAME.w}" height="${FRAME.h}" rx="34" fill="#ffffff" filter="url(#shadow)"/>
    ${parts.join('\n')}
  </svg>`;

  const layers = [];
  const photo = await loadPhoto(o.photo);
  if (photo) {
    try {
      layers.push({ input: await fillFrame(photo), left: FRAME.x, top: FRAME.y });
    } catch (err) {
      console.error('[card] foto inválida:', err.message);
    }
  }
  if (!layers.length) {
    // sem foto: logo grande no lugar
    const S = 300;
    const round = Buffer.from(`<svg width="${S}" height="${S}"><circle cx="${S / 2}" cy="${S / 2}" r="${S / 2}"/></svg>`);
    const logo = await sharp(await sharp(fs.readFileSync(path.join(ROOT, 'public', 'logo.png'))).resize(S, S).png().toBuffer())
      .composite([{ input: round, blend: 'dest-in' }])
      .png()
      .toBuffer();
    layers.push({ input: logo, left: Math.round(FRAME.x + (FRAME.w - S) / 2), top: Math.round(FRAME.y + (FRAME.h - S) / 2) });
  }

  // marca: logo redonda no canto inferior direito
  const L = 210;
  const brand = await brandLogo(L);
  layers.push({ input: brand, left: W - P - L + 16, top: H - L - 22 });
  if (badge) layers.push({ input: Buffer.from(badge), left: 0, top: 0 });

  const svgPng = await sharp(Buffer.from(svg)).png().toBuffer();
  const out = path.join(CARD_DIR, `${o.id || Date.now()}.jpg`);
  await sharp(svgPng)
    .composite(layers)
    .jpeg({ quality: 93, mozjpeg: true, chromaSubsampling: '4:4:4' })
    .toFile(out);
  return out;
}

/** Linha que parece chamada de anúncio ("MENOR PREÇO NESSA LAVADORA"): quase tudo maiúsculo. */
function isHook(line) {
  const letters = noEmoji(line).replace(/[^\p{L}]/gu, '');
  if (letters.length < 4) return true;
  const upper = letters.replace(/[^\p{Lu}]/gu, '').length;
  return upper / letters.length > 0.7;
}

/**
 * Nome do produto para a foto. Ordem: nome lido na página da loja → título da oferta, a não ser
 * que seja só a chamada; aí procura no texto a primeira linha com cara de nome de produto.
 */
export function productName(offer) {
  if (offer.productName) return offer.productName;
  const title = offer.title || '';
  if (!offer.clone || !isHook(title) || !offer.text) return title;
  const candidate = offer.text
    .split(/\r?\n/)
    .map((l) => l.replace(/[*_~]/g, '').trim())
    .find((l) => l && !/https?:\/\//.test(l) && !/R\$\s*\d|\d+,\d{2}/.test(l) && !/cupo[mn]/i.test(l) && !/^(loja|link|compre|de|por)\b/i.test(l) && !isHook(l));
  return candidate || title;
}

/** Dados do card a partir de uma oferta da fila (manual, Shopee ou copiada de grupo). */
export function cardData(offer) {
  const fromText = offer.text ? pricesFromText(offer.text) : {};
  return {
    id: offer.id,
    title: productName(offer),
    store: offer.store,
    price: offer.price ?? fromText.price ?? null,
    oldPrice: offer.oldPrice ?? fromText.oldPrice ?? null,
    discount: offer.discount ?? null,
    coupon: offer.coupon ?? null,
    installments: offer.installments ?? fromText.installments ?? null,
    photo: offer.imagePath || offer.imageUrl || null,
  };
}

/**
 * Imagem que vai no post. Com `message.card` ligado, gera o card; se não tiver preço
 * (não dá para montar um card útil) ou der erro, usa a foto original. Sem foto do produto
 * não gera card (nunca vai a logo no lugar do produto). Post de cupom leva sempre a imagem do cupom.
 */
export async function offerImage(offer, enabled = true) {
  const original = offer.imagePath || offer.imageUrl || null;
  if (offer.kind === 'cupom') {
    if (original) return { image: original, card: null }; // você escolheu uma imagem: vale a sua
    try {
      const card = await renderCouponCard(offer);
      return { image: card, card };
    } catch (err) {
      console.error('[card] não gerou a imagem do cupom:', err.message);
      return { image: null, card: null };
    }
  }
  if (!enabled) return { image: original, card: null };
  const data = cardData(offer);
  if (!data.price) return { image: original, card: null };
  const photo = await loadPhoto(data.photo);
  if (!photo) return { image: null, card: null };
  try {
    const card = await renderCard({ ...data, photo });
    return { image: card, card };
  } catch (err) {
    console.error('[card] não gerou o card:', err.message);
    return { image: original, card: null };
  }
}

export function deleteCard(file) {
  if (file && file.startsWith(CARD_DIR)) fs.rm(file, { force: true }, () => {});
}
