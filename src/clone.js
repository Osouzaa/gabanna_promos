// Lê promoções de grupos "fonte", troca os links pelos seus e coloca na fila de postagem.
import fs from 'node:fs';
import path from 'node:path';
import { downloadMediaMessage, normalizeMessageContent } from 'baileys';
import { config } from './config.js';
import { DATA_DIR } from './paths.js';
import { enqueue, wasSeenRecently, recordCoupon, addBlocked, isExpired } from './db.js';
import { checkFilters } from './filters.js';
import { applyCouponRules } from './coupons.js';
import { pricesFromText } from './card.js';
import { isMlUrl, toMyMlLink } from './sources/mercadolivre.js';
import { detectStore, convertOtherStore } from './sources/manual.js';

export const MEDIA_DIR = path.join(DATA_DIR, 'media');
fs.mkdirSync(MEDIA_DIR, { recursive: true });

export const cloneStats = { read: 0, queued: 0, skipped: 0, last: null, ignored: [] };

/** Guarda as últimas ofertas ignoradas (e o motivo) para aparecerem no painel. */
function ignore(reason, { text = '', url = '', group = '' } = {}) {
  cloneStats.skipped++;
  const title = text.split('\n').map((l) => l.replace(/[*_~]/g, '').trim()).find((l) => l && !/https?:\/\//.test(l)) || url;
  cloneStats.ignored.unshift({ title: title.slice(0, 120), reason, url, group, at: Date.now() });
  cloneStats.ignored.length = Math.min(cloneStats.ignored.length, 30);
  console.log(`[clone] ignorada: "${title.slice(0, 50)}" (${reason})`);
}

/** Por que um link não virou seu. */
function whyNotConverted(url) {
  if (isMlUrl(url)) return 'Não achei o produto do Mercado Livre nesse link';
  const store = detectStore(url);
  if (store === 'Shopee') return config.shopee.appId ? 'Falhou converter o link da Shopee' : 'Link da Shopee: falta configurar sua conta de afiliado Shopee';
  if (store === 'Amazon') return config.amazon.tag ? 'Falhou converter o link da Amazon' : 'Link da Amazon: falta configurar sua tag de afiliado Amazon';
  if (store === 'Shein') return 'Link da Shein: o robô ainda não converte Shein';
  return `Loja não suportada (${(() => { try { return new URL(url).hostname; } catch { return url; } })()})`;
}

const URL_RE = /https?:\/\/[^\s<>"']+/gi;
// tira pontuação/markdown do WhatsApp que gruda no fim do link: *link* _link_ (link).
const cleanUrl = (u) => u.replace(/[*_~.,;:!?)\]]+$/, '');

// Palavras em maiúsculas que aparecem perto de "cupom" mas não são código.
const NOT_CODE = new Set(['CUPOM', 'CUPONS', 'FRETE', 'GRATIS', 'GRÁTIS', 'DESCONTO', 'LINK', 'AQUI', 'ABAIXO', 'APLICAR', 'ATIVAR', 'RESGATE', 'RESGATAR', 'NOVO', 'NOVOS', 'MELI', 'LOJA', 'SITE', 'VALOR', 'HOJE']);

/**
 * Acha códigos de cupom no texto: "Use o Cupom: TODOSITE2111", "CUPOM *ABC10*",
 * "🎟️ cupom de R$20: XYZ20". Só considera códigos em maiúsculas com 4+ caracteres e
 * pelo menos uma letra, na mesma linha da palavra "cupom".
 */
export function extractCoupons(text) {
  const codes = new Set();
  for (const line of text.split('\n')) {
    const at = line.search(/cupo[mn]/i);
    if (at < 0) continue;
    const rest = line.slice(at).replace(URL_RE, ' ').replace(/[*_~`]/g, ' ');
    for (const [tok] of rest.matchAll(/(?<![\w$])[A-Z0-9][A-Z0-9-]{3,24}(?![\w])/g)) {
      if (/[A-Z]/.test(tok) && !NOT_CODE.has(tok)) {
        codes.add(tok);
        break; // um código por linha
      }
    }
  }
  return [...codes];
}

const STORE_LINE = { 'Mercado Livre': 'Loja no Mercado Livre:', Amazon: 'Loja na Amazon:', Shopee: 'Loja na Shopee:', Shein: 'Loja na Shein:' };
// tira negrito/itálico do WhatsApp e emojis do começo da linha (🔥, ✅, 🛒...)
const strip = (s) => s.replace(/[*_~]/g, '').replace(/^[\p{Extended_Pictographic}️‍\s]+/u, '').trim();
const endsWithEmoji = (s) => /\p{Extended_Pictographic}️?$/u.test(s);

/**
 * Remonta a oferta no padrão:
 *   Título
 *
 *   De R$ 599 Por R$ 251 💵
 *   Use o Cupom: SOHOJE 📌
 *
 *   Loja no Mercado Livre:
 *   link
 * Retorna null se não achar título e preço (aí o robô mantém o texto original).
 */
export function buildPost(text, { link, store, coupons }) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const isInfo = (l) => /https?:\/\//.test(l) || /cupo[mn]/i.test(l) || /^(loja|link|compre)\b/i.test(strip(l));
  const title = lines.map(strip).find((l) => l && !isInfo(l) && !/R\$\s*\d/.test(l));
  const prices = lines.filter((l) => /R\$\s*\d/.test(l) && !isInfo(l)).map(strip);
  if (!title || !prices.length) return null;

  let price = prices.join(' ');
  if (/^R\$/.test(price)) price = `Por ${price}`;
  if (!endsWithEmoji(price)) price += ' 💵';
  const out = [title, '', price];
  for (const code of coupons) out.push(`Use o Cupom: ${code} 📌`);
  out.push('', STORE_LINE[store] || 'Link:', link);
  return out.join('\n');
}

function getText(content) {
  return content?.conversation || content?.extendedTextMessage?.text || content?.imageMessage?.caption || content?.videoMessage?.caption || '';
}

/**
 * Descrição do produto na mensagem: as linhas que não são link, preço nem cupom.
 * Usa várias linhas porque a 1ª costuma ser só a chamada ("ELE SEPARA ÁGUA SUJA!") e o
 * nome do produto vem depois.
 */
function messageTitle(text) {
  return text
    .split('\n')
    .map((l) => l.replace(/[*_~]/g, '').trim())
    .filter((l) => l && !/https?:\/\//.test(l) && !/R\$\s*\d|\d+,\d{2}/.test(l) && !/cupo[mn]/i.test(l) && !/^(loja|link|compre)\b/i.test(l))
    .slice(0, 4)
    .join(' ');
}

/**
 * Converte um link para o seu. Retorna { link, key, store } ou null.
 * `hint` = título da oferta, para conferir se o link leva ao mesmo produto.
 */
async function convert(url, hint = '') {
  try {
    if (isMlUrl(url)) {
      const r = await toMyMlLink(url, { hint });
      if (r?.mismatch) {
        // o link leva a outro produto (ex.: mensagem fala iPhone 18, link abre iPhone 15):
        // a oferta vai para "Barradas", onde dá para postar mesmo assim
        cloneStats.mismatch = (cloneStats.mismatch || 0) + 1;
        cloneStats.lastMismatch = { title: hint, product: r.productText, source: url, at: Date.now() };
        console.log(`[clone] barrada: "${hint.slice(0, 50)}" mas o link abre "${r.productText}" (${url})`);
      }
      return (
        r && {
          link: r.link,
          key: `ml:${r.itemId}`,
          store: 'Mercado Livre',
          image: r.image,
          productTitle: r.title || null, // nome do produto na página do ML (vai na foto)
          mismatch: r.mismatch ? `O link abre outro produto: "${r.productText}"` : null,
        }
      );
    }
    const store = detectStore(url);
    const link = await convertOtherStore(url, store);
    return link && { link, key: `link:${link}`, store };
  } catch (err) {
    console.error('[clone] erro convertendo', url, err.message);
    return null;
  }
}

// ---- Filtro por pessoa ----------------------------------------------------------------
// No WhatsApp novo o remetente pode vir como telefone (5581...@s.whatsapp.net) ou como LID
// (id interno, 1234...@lid). O Baileys manda os dois quando sabe: participant e participantAlt.
const digits = (s) => String(s || '').split('@')[0].split(':')[0].replace(/\D/g, '');

/** Variações de um número BR com e sem o 9 depois do DDD (contas antigas não têm o 9). */
function variants(d) {
  const out = new Set([d]);
  const br = d.startsWith('55') ? d : d.length <= 11 ? `55${d}` : d;
  out.add(br);
  if (/^55\d{2}9\d{8}$/.test(br)) out.add(br.slice(0, 4) + br.slice(5)); // tira o 9
  if (/^55\d{2}[2-9]\d{7}$/.test(br)) out.add(`${br.slice(0, 4)}9${br.slice(4)}`); // põe o 9
  return out;
}

function senderIds(msg) {
  return [msg.key.participant, msg.key.participantAlt].map(digits).filter(Boolean);
}

export function isAllowedSender(msg, allowed = config.clone.sourceSenders) {
  if (!allowed?.length) return true; // lista vazia = copia de todo mundo
  const ids = senderIds(msg);
  return allowed.some((a) => {
    const v = variants(digits(a));
    return ids.some((id) => v.has(id));
  });
}

/** Últimos remetentes que postaram links nos grupos copiados (para escolher no painel). */
export const recentSenders = new Map();
function rememberSender(msg) {
  const ids = [msg.key.participant, msg.key.participantAlt].filter(Boolean);
  const phone = ids.find((j) => j.endsWith('@s.whatsapp.net'));
  const lid = ids.find((j) => j.endsWith('@lid'));
  const id = digits(phone || ids[0]);
  if (!id) return;
  const s = recentSenders.get(id) || { id, count: 0 };
  Object.assign(s, {
    name: msg.pushName || s.name || '',
    phone: phone ? digits(phone) : s.phone || null,
    lid: lid ? digits(lid) : s.lid || null,
    group: msg.key.remoteJid,
    at: Date.now(),
    count: s.count + 1,
  });
  recentSenders.set(id, s);
  if (recentSenders.size > 50) recentSenders.delete([...recentSenders.values()].sort((a, b) => a.at - b.at)[0].id);
}

export async function handleMessage(sock, msg, type = 'notify') {
  const jid = msg.key.remoteJid;
  if (type !== 'notify' || !config.clone.sourceGroups.includes(jid) || msg.key.fromMe) return;
  const content = normalizeMessageContent(msg.message);
  const text = getText(content);
  const urls = [...new Set((text.match(URL_RE) || []).map(cleanUrl))];
  if (!urls.length) return;
  rememberSender(msg);
  if (!isAllowedSender(msg)) return; // não é uma das pessoas escolhidas
  cloneStats.read++;
  // a validade conta de quando a mensagem foi enviada (depois de uma queda elas chegam atrasadas)
  const sentAt = Number(msg.messageTimestamp) * 1000;
  const receivedAt = sentAt > 0 ? Math.min(sentAt, Date.now()) : Date.now();
  if (isExpired({ clone: true, receivedAt, coupon: extractCoupons(text)[0] })) {
    return ignore('Vencida: a mensagem é antiga, o preço ou o cupom pode não valer mais', { text, url: urls[0], group: jid });
  }

  let newText = text;
  let first = null;
  let converted = 0;
  // com um link só, o título da mensagem é desse produto: serve para conferir o link
  const hint = urls.length === 1 ? messageTitle(text) : '';
  for (const url of urls) {
    const conv = await convert(url, hint);
    if (conv) {
      newText = newText.split(url).join(conv.link);
      first ??= { ...conv, sourceUrl: url };
      converted++;
    }
  }
  if (!first) {
    // nenhum link virou seu → não posta
    return ignore(whyNotConverted(urls[0]), { text, url: urls[0], group: jid });
  }
  if (wasSeenRecently(first.key)) {
    return ignore('Repetida: esse produto já foi postado ou copiado nos últimos 7 dias', { text, url: first.sourceUrl, group: jid });
  }

  // Remove linhas com convite de grupo, redes sociais e links que não viraram seus
  // (qualquer link original que sobrou no texto não foi convertido).
  const blocked = config.clone.removeLinesWith;
  newText = newText
    .split('\n')
    .filter((line) => !blocked.some((b) => line.includes(b)))
    .filter((line) => !urls.some((u) => line.includes(u)))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Foto: imagem enviada, ou a miniatura da prévia do link (meli.la etc.).
  let imagePath = null;
  const ext = content?.extendedTextMessage;
  if (content?.imageMessage || ext?.thumbnailDirectPath || ext?.jpegThumbnail?.length) {
    let buf = null;
    try {
      buf = await downloadMediaMessage(msg, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage });
    } catch (err) {
      if (ext?.jpegThumbnail?.length) buf = Buffer.from(ext.jpegThumbnail); // miniatura pequena, melhor que nada
      else console.error('[clone] não baixou a imagem:', err.message);
    }
    if (buf?.length) {
      imagePath = path.join(MEDIA_DIR, `${msg.key.id}.jpg`);
      fs.writeFileSync(imagePath, buf);
    }
  }

  // Cupons: os de outros afiliados viram o seu; os proibidos saem da mensagem.
  const seenCoupons = extractCoupons(newText);
  const rules = applyCouponRules(newText, first.store);
  newText = rules.text;
  for (const c of rules.changes) console.log(`[clone] cupom ${c.code} ${c.action === 'replace' ? `trocado por ${c.to}` : 'apagado da mensagem'}`);
  const coupons = extractCoupons(newText);
  // Uma oferta por mensagem vira o formato padrão; mensagens com vários produtos ficam como vieram.
  if (converted === 1) newText = buildPost(newText, { link: first.link, store: first.store, coupons }) || newText;
  const title = newText.split('\n').find((l) => l.trim() && !/https?:\/\//.test(l))?.replace(/[*_~]/g, '').trim() || 'Oferta';
  // anota os cupons como vieram no grupo (para você marcar no painel de quem é cada um)
  for (const code of seenCoupons) recordCoupon({ code, store: first.store, title: title.slice(0, 120), link: first.link });

  const { price, oldPrice } = pricesFromText(newText);
  const offer = {
    key: first.key,
    store: first.store,
    title: title.slice(0, 120),
    productName: first.productTitle || null,
    text: newText,
    imagePath,
    imageUrl: imagePath ? null : first.image || null, // foto da vitrine do ML, se a mensagem veio sem
    link: first.link,
    sourceUrl: first.sourceUrl, // link original do grupo (para conferir casos estranhos)
    sourceGroup: jid, // de qual grupo veio (relatório)
    receivedAt,
    coupon: coupons[0] || null,
    couponChanges: rules.changes.length ? rules.changes : undefined,
    price,
    discountPct: price && oldPrice ? Math.round((1 - price / oldPrice) * 100) : null,
    clone: true,
    manual: false,
    score: 0,
  };

  // produto que não confere ou barrado pelos filtros: vai para "Barradas" (dá para postar mesmo assim)
  const reason = first.mismatch || checkFilters(offer);
  if (reason) {
    addBlocked(offer, reason);
    cloneStats.skipped++;
    if (!first.mismatch) console.log(`[clone] barrada: ${title.slice(0, 50)} (${reason})`);
    return;
  }

  const ok = enqueue(offer);
  if (ok) {
    cloneStats.queued++;
    cloneStats.last = { title, at: Date.now() };
    console.log(`[clone] na fila: ${title.slice(0, 60)}`);
  } else {
    ignore('Repetida: esse produto já está na fila', { text: newText, url: first.sourceUrl, group: jid });
  }
}
