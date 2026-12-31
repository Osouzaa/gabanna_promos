// Postagem de cupom (página Cupons): monta o texto, coloca o seu link de afiliado e cria a
// oferta para a fila. O texto vai pronto (templated: false), sem passar pelo modelo de produto.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { saveMedia } from '../media.js';
import { cleanCode, COUPON_STORES } from '../coupons.js';
import { convertOtherStore, detectStore, magaluStoreId } from './manual.js';
import { geradorStatus, generateMeliLink } from './mlgerador.js';
import { myMlParams } from './mercadolivre.js';
import { ownsMeliLink } from '../affiliate.js';


/** Para onde vai o seu link num cupom do Mercado Livre que não tem página própria. */
export const ML_DEALS = 'https://www.mercadolivre.com.br/ofertas';

/** "CODIGO - o que ele dá", um por linha. Aceita só o código também. */
export function parseCoupons(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = line.trim().match(/^(\S+)\s*(?:[-–—:|]\s*)?(.*)$/);
    if (!m) continue;
    const code = cleanCode(m[1]);
    if (code.length >= 3 && !out.some((c) => c.code === code)) out.push({ code, benefit: m[2].trim().slice(0, 120) });
  }
  return out.slice(0, 15);
}

/**
 * Troca o link colado pelo seu. Retorna { link, warning }: `warning` diz quando não deu para
 * garantir que o link é seu (a comissão pode ir para outra pessoa).
 */
export async function couponLink(url, store) {
  const link = String(url || '').trim();
  if (!link) return { link: '', warning: null };
  if (!/^https?:\/\/\S+$/.test(link)) throw new Error('Link inválido: comece com https://');
  const unsure = (why) => ({ link, warning: `${why} Sem a confirmação de que o link é seu, o post vai para Barradas na hora de sair.` });
  if (detectStore(link) !== store) return unsure(`Esse link não parece ser de ${store}.`);
  const u = new URL(link);

  if (store === 'Mercado Livre') {
    if (u.hostname === 'meli.la') return (await ownsMeliLink(link)) ? { link, warning: null } : unsure('Não consegui confirmar que esse meli.la é da sua conta.');
    if (geradorStatus().configured && !link.startsWith(ML_DEALS)) { // o gerador só aceita produto
      try {
        return { link: (await generateMeliLink(link)).short, warning: null };
      } catch (err) {
        console.error('[cupom] gerador:', err.message);
      }
    }
    const params = myMlParams();
    if (!params) return unsure('O Mercado Livre não está conectado em Conexões.');
    for (const [k, v] of params) u.searchParams.set(k, v);
    return { link: u.toString(), warning: null };
  }
  if (store === 'Amazon') {
    if (!config.amazon.tag || !/amazon\./.test(u.hostname)) return unsure('Não coloquei a sua tag da Amazon.');
    u.searchParams.set('tag', config.amazon.tag);
    return { link: u.toString(), warning: null };
  }
  const mine = await convertOtherStore(link, store).catch((err) => {
    console.error(`[cupom] ${store}:`, err.message);
    return null;
  });
  if (mine) return { link: mine, warning: null };
  if (store === 'Magalu' && magaluStoreId() && u.pathname.startsWith(`/${magaluStoreId()}`)) return { link, warning: null };
  return unsure(`Não consegui converter o link da ${store}.`);
}

export function couponText({ store, title, coupons, link, note, linkLabel = 'Resgate aqui' }) {
  const lines = [`🎟️ *${title || `CUPOM ${store.toUpperCase()}`}*`, ''];
  for (const c of coupons) {
    if (c.benefit) lines.push(`✅ ${c.benefit}`);
    if (c.code) lines.push(`Use o cupom: *${c.code}*`);
    lines.push('');
  }
  if (link) lines.push(`🔗 ${linkLabel}: ${link}`, '');
  if (note) lines.push(note, '');
  lines.push('⏳ Cupom é limitado e pode acabar a qualquer momento.');
  if (config.message?.footer) lines.push('', config.message.footer);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Lê o formulário. `finalLink` é o link já convertido na prévia (não gera de novo). */
export async function buildCoupon(input = {}) {
  const store = COUPON_STORES.includes(input.store) ? input.store : null;
  if (!store) throw new Error('Escolha a loja');
  const coupons = parseCoupons(input.coupons);
  const title = String(input.title || '').trim().slice(0, 100);
  const note = String(input.note || '').trim().slice(0, 500);
  const { link, warning } =
    typeof input.finalLink === 'string' ? { link: input.finalLink.trim(), warning: null } : await couponLink(input.link, store);
  if (!coupons.length && !link) throw new Error('Coloque pelo menos um cupom ou um link');
  return { store, title, note, coupons, link, warning, text: couponText({ store, title, coupons, link, note, linkLabel: input.linkLabel }) };
}

/** Cria a oferta da fila a partir do cupom montado. */
export async function couponOffer(built, input = {}) {
  const { store, title, coupons, link } = built;
  const text = String(input.text || '').trim().slice(0, 3000) || built.text;
  if (link && !text.includes(link)) throw new Error('O texto precisa continuar com o link');

  const time = (v, label) => {
    if (!v) return undefined;
    const t = Number(v);
    if (!(t > Date.now())) throw new Error(`${label} precisa ser no futuro`);
    return t;
  };
  const scheduledAt = time(input.scheduledAt, 'A hora agendada');
  const validUntil = time(input.validUntil, 'A validade do cupom');
  if (scheduledAt && validUntil && scheduledAt >= validUntil) throw new Error('A hora agendada é depois do fim do cupom');

  let imagePath = null;
  const m = String(input.imageData || '').match(/^data:image\/(png|jpe?g|webp);base64,(.+)$/);
  if (m) {
    imagePath = await saveMedia(`manual-${crypto.randomUUID()}`, Buffer.from(m[2], 'base64'));
  }

  const codes = coupons.map((c) => c.code);
  return {
    key: `cupom:${store}:${codes.join('+') || link}`,
    kind: 'cupom',
    store,
    title: title || `Cupom ${store}${codes.length ? `: ${codes.join(', ')}` : ''}`,
    coupon: codes[0] || null,
    coupons: codes.length > 1 ? codes : null,
    benefits: coupons,
    link,
    linkFinal: true, // o link já é o definitivo: o envio não tenta gerar outro
    linkType: /^https?:\/\/meli\.la\//i.test(link) ? 'meli' : undefined,
    text,
    templated: false,
    imagePath,
    imageUrl: /^https?:\/\//.test(input.imageUrl || '') ? input.imageUrl.trim() : null,
    manual: true,
    score: 0,
    scheduledAt,
    validUntil,
  };
}
