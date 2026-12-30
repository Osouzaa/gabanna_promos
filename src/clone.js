// Lê promoções de grupos "fonte", troca os links pelos seus e coloca na fila de postagem.
import { downloadMediaMessage, normalizeMessageContent } from 'baileys';
import { config } from './config.js';
import { notifyOwner } from './whatsapp.js';
import { MEDIA_DIR, saveMedia } from './media.js';
import { enqueue, wasSeenRecently, recordCoupon, addBlocked, isExpired, pendingOffers } from './db.js';
import { checkFilters, stripPromo } from './filters.js';
import { applyCouponRules, extractCoupons, parseCouponNotice, parseLinkCoupon, namesProduct } from './coupons.js';
import { couponLink, couponText, ML_DEALS } from './sources/coupon-post.js';
import { pricesFromText } from './card.js';
import { isMlUrl, toMyMlLink } from './sources/mercadolivre.js';
import { detectStore, convertOtherStore, couponPageLink } from './sources/manual.js';

export { MEDIA_DIR };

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
  if (store === 'Magalu') return config.magalu?.store ? 'Falhou converter o link da Magalu' : 'Link da Magalu: falta conectar sua loja Parceiro Magalu';
  if (store === 'Shein') return 'Link da Shein: o robô ainda não converte Shein';
  return `Loja não suportada (${(() => { try { return new URL(url).hostname; } catch { return url; } })()})`;
}

const URL_RE = /https?:\/\/[^\s<>"']+/gi;
// tira pontuação/markdown do WhatsApp que gruda no fim do link: *link* _link_ (link).
const cleanUrl = (u) => u.replace(/[*_~.,;:!?)\]]+$/, '');

export { extractCoupons };

// tira negrito/itálico do WhatsApp e emojis do começo da linha (🔥, ✅, 🛒...)
const strip = (s) => s.replace(/[*_~]/g, '').replace(/^[\p{Extended_Pictographic}️‍\s]+/u, '').trim();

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

/**
 * Mensagem com um produto só: título e preços para montar o post no seu modelo.
 * Retorna null quando não dá para ler com segurança (aí o texto original é mantido).
 */
export function parseSingleOffer(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const isInfo = (l) => /https?:\/\//.test(l) || /cupo[mn]/i.test(l) || /^(loja|link|compre)\b/i.test(strip(l));
  const title = lines.map(strip).find((l) => l && !isInfo(l) && !/R\$\s*\d/.test(l));
  const priceLines = lines.filter((l) => /R\$\s*\d/.test(l) && !isInfo(l));
  const { price, oldPrice, installments } = pricesFromText(text);
  if (!title || !price) return null;
  // mais de dois valores (fora as parcelas): kit, variações etc. Não dá para saber qual é qual
  const values = priceLines.join(' ').replace(/\d{1,2}\s*x\s*(?:de\s*)?R\$\s*[\d.,]+/gi, ' ').match(/R\$\s*\d[\d.]*(?:,\d{1,2})?/g) || [];
  if (new Set(values.map((v) => v.replace(/\s/g, ''))).size > 2) return null;
  return { title, price, oldPrice, installments, pix: priceLines.some((l) => /\bpix\b/i.test(l)) };
}

/**
 * Valida a mensagem de um grupo e monta a oferta, sem gravar nada (usado também em "Testar mensagem").
 * Retorna { action: 'queue' | 'blocked' | 'ignored', reason, offer, checks, seenCoupons, url }.
 */
export async function processText({ text, jid = '', receivedAt = Date.now() }) {
  const urls = [...new Set((text.match(URL_RE) || []).map(cleanUrl))];
  const checks = [];
  const check = (ok, note) => checks.push({ ok, note });
  const ignored = (reason, url = urls[0]) => ({ action: 'ignored', reason, url, offer: null, checks: [...checks, { ok: false, note: reason }], seenCoupons: [] });
  if (!urls.length) return ignored('A mensagem não tem link');
  if (isExpired({ clone: true, receivedAt, coupon: extractCoupons(text)[0] })) {
    return ignored('Vencida: a mensagem é antiga, o preço ou o cupom pode não valer mais');
  }

  // aviso de cupom: todos os links são da mesma loja (fora convite de grupo e rede social)
  const shop = urls.filter((u) => !config.clone.removeLinesWith.some((b) => u.includes(b)));
  const stores = [...new Set(shop.map(detectStore))];
  if (stores.length === 1 && NOTICE_STORES.includes(stores[0])) {
    const notice = await couponNotice({ text, jid, receivedAt, url: shop[0], store: stores[0] });
    if (notice) return notice;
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
  if (!first) return ignored(whyNotConverted(urls[0])); // nenhum link virou seu → não posta
  check(true, `Link convertido para o seu (${first.store})`);
  if (wasSeenRecently(first.key)) return ignored(`Repetida: esse produto já foi postado nas últimas ${config.clone.repeatHours} h`, first.sourceUrl);
  if (first.mismatch) check(false, first.mismatch);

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
  newText = stripPromo(newText);

  // Cupons: público fica; de outro afiliado vira o seu; de programa exclusivo sai.
  const seenCoupons = extractCoupons(newText); // como vieram no grupo
  const rules = applyCouponRules(newText, first.store);
  newText = rules.text;
  for (const c of rules.changes) check(c.action !== 'review', couponNote(c));

  // Uma oferta por mensagem vai no seu modelo; vários produtos ficam como vieram.
  const parsed = converted === 1 ? parseSingleOffer(newText) : null;
  const firstLine = newText.split('\n').find((l) => l.trim() && !/https?:\/\//.test(l))?.replace(/[*_~]/g, '').trim();
  const title = (parsed?.title || firstLine || 'Oferta').slice(0, 120);
  const { price, oldPrice, installments } = parsed || pricesFromText(newText);
  const changed = rules.changes.filter((c) => c.action === 'replace' || c.action === 'remove');
  const offer = {
    key: first.key,
    store: first.store,
    title,
    // link que abre outro produto: nada dele (nome, foto, modelo) pode se misturar com a mensagem
    productName: first.mismatch ? null : first.productTitle || null,
    text: newText,
    templated: !!parsed && !first.mismatch,
    imagePath: null,
    imageUrl: first.mismatch ? null : first.image || null, // foto da vitrine do ML (a da mensagem tem preferência)
    link: first.link,
    sourceUrl: first.sourceUrl, // link original do grupo (para conferir casos estranhos)
    sourceGroup: jid, // de qual grupo veio (relatório)
    originalText: text.slice(0, 3000), // mensagem como chegou (para conferir como o post foi montado)
    receivedAt,
    coupon: rules.coupons[0] || null,
    coupons: rules.coupons.length > 1 ? rules.coupons : null,
    couponChanges: changed.length ? changed : undefined,
    price,
    oldPrice,
    installments,
    pix: parsed?.pix || undefined,
    discountPct: price && oldPrice ? Math.round((1 - price / oldPrice) * 100) : null,
    checks,
    clone: true,
    manual: false,
    score: 0,
  };

  // produto que não confere, cupom em dúvida ou barrado pelos filtros: vai para "Barradas"
  let reason = first.mismatch;
  if (!reason && rules.priceLost) reason = 'O preço dependia de um cupom que foi removido';
  if (!reason && rules.review.length) reason = `Cupom ${rules.review.join(', ')} sem regra: classifique em "Cupons encontrados"`;
  if (!reason) {
    reason = checkFilters(offer);
    check(!reason, reason || 'Passou nos filtros');
  }
  return { action: reason ? 'blocked' : 'queue', reason, url: first.sourceUrl, offer, checks, seenCoupons };
}

const NOTICE_STORES = ['Mercado Livre', 'Shopee', 'Magalu'];

/**
 * Aviso de cupom. No Mercado Livre o link do grupo abre a vitrine de quem postou (e nela um produto
 * qualquer), então não serve para conferir nem para aproveitar. Sai um post de cupom com os códigos
 * e o SEU link para a página de ofertas. Retorna null se a mensagem não for um aviso de cupom.
 */
async function couponNotice({ text, jid, receivedAt, url, store }) {
  const ml = store === 'Mercado Livre';
  const coded = !!parseCouponNotice(text);
  const benefit = coded || ml ? null : parseLinkCoupon(text); // Shopee e Magalu: cupom que se resgata na página
  if (!coded && !benefit) return null;
  const page = ml ? null : await couponPageLink(url, store);
  // o link abre um produto e a mensagem fala dele: é oferta com cupom, segue o caminho normal
  if (page?.product && (!coded || namesProduct(text))) return null;
  // sem código, o cupom é a página: sem o seu link para ela não há o que postar
  if (!coded && !page.exact) return null;
  const checks = [{ ok: true, note: 'Aviso de cupom: vira um post só com o cupom' }];
  const seenCoupons = extractCoupons(text);
  const rules = applyCouponRules(text, store); // cupom de outro afiliado sai ou vira o seu
  for (const c of rules.changes) checks.push({ ok: c.action !== 'review', note: couponNote(c) });
  const coupons = coded ? parseCouponNotice(rules.text) : [{ code: '', benefit }];
  const ignored = (reason) => ({ action: 'ignored', reason, url, offer: null, checks: [...checks, { ok: false, note: reason }], seenCoupons });
  if (!coupons) return ignored('O cupom é de outro afiliado ou está nas suas regras de bloqueio');
  const codes = coupons.map((c) => c.code).filter(Boolean);
  const key = `cupom:${store}:${codes.join('+') || benefit.toLowerCase()}`;
  if (wasSeenRecently(key, 24)) return ignored('Repetida: esse cupom já saiu nas últimas 24 h');
  const mine = page || (await couponLink(ML_DEALS, store).catch(() => ({ link: '', warning: 'erro' })));
  const link = mine.warning ? '' : mine.link; // sem link seu garantido, sai só o código
  checks.push({ ok: !!link, note: link ? 'Link: página da loja com a sua identificação' : `Sem o seu link (${store}): o post vai só com o código` });
  const offer = {
    key,
    kind: 'cupom',
    store,
    benefits: coupons,
    title: `Cupom ${store}: ${codes.join(', ') || benefit}`.slice(0, 120),
    text: couponText({ store, coupons, link, linkLabel: codes.length ? 'Aproveite aqui' : 'Resgate aqui' }),
    templated: false,
    imagePath: null,
    imageUrl: null,
    link,
    linkFinal: true, // já é o definitivo: o envio não tenta gerar outro
    linkType: /^https?:\/\/meli\.la\//i.test(link) ? 'meli' : undefined,
    sourceUrl: url,
    sourceGroup: jid,
    originalText: text.slice(0, 3000),
    receivedAt,
    coupon: codes[0] || null,
    coupons: codes.length > 1 ? codes : null,
    checks,
    clone: true,
    manual: false,
    pinnedAt: Date.now(), // cupom acaba rápido: passa na frente da fila
    score: 0,
  };
  let reason = rules.review.length ? `Cupom ${rules.review.join(', ')} sem regra: classifique em "Cupons encontrados"` : null;
  if (!reason) {
    reason = checkFilters(offer);
    checks.push({ ok: !reason, note: reason || 'Passou nos filtros' });
  }
  return { action: reason ? 'blocked' : 'queue', reason, url, offer, checks, seenCoupons };
}

function couponNote({ code, kind, action, to }) {
  if (action === 'replace') return `Cupom ${code}: de outro afiliado, trocado por ${to}`;
  if (action === 'review') return `Cupom ${code}: sem regra, precisa da sua revisão`;
  const why = { mine: 'é o seu', public: 'público', unknown: 'sem regra', exclusive: 'programa exclusivo', nominal: 'de outro afiliado e você não tem cupom nessa loja' }[kind];
  return `Cupom ${code}: ${action === 'remove' ? 'removido' : 'mantido'} (${why})`;
}

export async function handleMessage(sock, msg, type = 'notify') {
  const jid = msg.key.remoteJid;
  if (type !== 'notify' || !config.clone.sourceGroups.includes(jid) || msg.key.fromMe) return;
  const content = normalizeMessageContent(msg.message);
  const text = getText(content);
  if (!text.match(URL_RE)) return;
  rememberSender(msg);
  if (!isAllowedSender(msg)) return; // não é uma das pessoas escolhidas
  cloneStats.read++;
  // a validade conta de quando a mensagem foi enviada (depois de uma queda elas chegam atrasadas)
  const sentAt = Number(msg.messageTimestamp) * 1000;
  const receivedAt = sentAt > 0 ? Math.min(sentAt, Date.now()) : Date.now();

  const { action, reason, offer, url, seenCoupons } = await processText({ text, jid, receivedAt });
  if (action === 'ignored') return ignore(reason, { text, url, group: jid });

  // Foto: imagem enviada, ou a miniatura da prévia do link (meli.la etc.).
  // Aviso de cupom fica sem ela: costuma ter a marca de quem postou.
  const ext = content?.extendedTextMessage;
  if (offer.kind !== 'cupom' && (content?.imageMessage || ext?.thumbnailDirectPath || ext?.jpegThumbnail?.length)) {
    let buf = null;
    try {
      buf = await downloadMediaMessage(msg, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage });
    } catch (err) {
      if (ext?.jpegThumbnail?.length) buf = Buffer.from(ext.jpegThumbnail); // miniatura pequena, melhor que nada
      else console.error('[clone] não baixou a imagem:', err.message);
    }
    if (buf?.length) {
      offer.imagePath = await saveMedia(msg.key.id, buf);
      offer.imageUrl = null;
    }
  }

  // anota os cupons como vieram no grupo (para você marcar no painel de quem é cada um)
  if (offer.kind === 'cupom') for (const c of offer.benefits.filter((b) => b.code)) recordCoupon({ code: c.code, store: offer.store, title: c.benefit, link: offer.link, notice: receivedAt });
  else for (const code of seenCoupons) recordCoupon({ code, store: offer.store, title: offer.title, link: offer.link });

  if (action === 'blocked') {
    addBlocked(offer, reason);
    cloneStats.skipped++;
    console.log(`[clone] barrada: ${offer.title.slice(0, 50)} (${reason})`);
    if (offer.kind === 'cupom') notifyOwner(offer.key, `🎟️ Chegou cupom, mas ele foi barrado: ${reason}.\n\n${offer.title}\n\nPara postar assim mesmo, abra o painel → Cupons.`);
    return;
  }

  if (enqueue(offer)) {
    cloneStats.queued++;
    if (pendingOffers().some((o) => o.key === offer.key) && offer.kind === 'cupom') notifyOwner(offer.key, `🎟️ Chegou cupom e ele está esperando a sua aprovação:\n\n${offer.title}\n\nAbra o painel → Aprovação. Em 2 horas ele vence.`);
    cloneStats.last = { title: offer.title, at: Date.now() };
    console.log(`[clone] na fila: ${offer.title.slice(0, 60)}`);
  } else {
    ignore('Repetida: esse produto já está na fila', { text: offer.text, url, group: jid });
  }
}
