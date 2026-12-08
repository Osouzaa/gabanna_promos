// Monta o texto do post a partir de um modelo (Configurações → Modelo do post).
// No modelo: {variavel} é trocada pelo valor; {{#bloco}} ... {{/bloco}} só aparece quando a
// variável do bloco tem valor e o bloco está ligado.
import { config } from './config.js';
import { productName } from './card.js';
import { stripPromo } from './filters.js';

const brl = (n) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export const DEFAULT_TEMPLATE = [
  '🎇 *{titulo}*:',
  '',
  '{{#preco_de}}De: {preco_de} ❌',
  '{{/preco_de}}{{#preco_por}}💸 *Por: {preco_por}* 🔥',
  '{{/preco_por}}{{#desconto}}🏷️ {desconto}% OFF',
  '{{/desconto}}{{#parcelas}}💳 {parcelas}',
  '{{/parcelas}}{{#preco_cupom}}✅ {preco_cupom} com cupom',
  '{{/preco_cupom}}',
  '🔗 Compre aqui: {link}',
  '',
  '{{#cupom}}🎟 Use o cupom: {cupom}',
  '',
  '{{/cupom}}{{#rodape}}{rodape}{{/rodape}}',
].join('\n');

export const TEMPLATE_BLOCKS = ['preco_de', 'desconto', 'parcelas', 'preco_cupom', 'cupom', 'rodape'];
export const TEMPLATE_STORES = ['Mercado Livre', 'Shopee', 'Amazon'];

/** Nome curto do produto, sem a marcação do WhatsApp, cortado numa palavra inteira. */
export function shortTitle(name, max = 60) {
  // sem marcação do WhatsApp e sem os emojis do começo (o modelo já põe o dele)
  const t = String(name || '').replace(/[*_~]/g, '').replace(/^[\p{Extended_Pictographic}️‍\s]+/u, '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  return cut.slice(0, cut.lastIndexOf(' ') > max / 2 ? cut.lastIndexOf(' ') : max).replace(/[\s,.:;|–-]+$/, '');
}

export function templateVars(o) {
  const i = o.installments;
  const discount = o.price && o.oldPrice > o.price ? Math.round((1 - o.price / o.oldPrice) * 100) : o.discount || null;
  return {
    titulo: shortTitle(productName(o), Number(config.message?.titleMax) || 60),
    titulo_completo: String(o.title || '').replace(/[*_~]/g, ''),
    loja: o.store || '',
    preco_de: o.oldPrice && o.price && o.oldPrice > o.price ? brl(o.oldPrice) : '',
    preco_por: o.price ? `${brl(o.price)}${o.pix ? ' no Pix' : ''}` : '',
    desconto: discount || '',
    parcelas: i?.count > 1 && i.value ? `em até ${i.count}x de ${brl(i.value)}${i.noInterest ? ' sem juros' : ''}` : '',
    preco_cupom: o.couponPrice && o.price && o.couponPrice < o.price ? brl(o.couponPrice) : '',
    cupom: o.coupons?.length > 1 ? o.coupons.join(' ou ') : o.coupon || '',
    link: o.link || '',
    rodape: config.message?.footer || '',
  };
}

export function renderTemplate(template, vars, blocks = {}) {
  return String(template)
    .replace(/\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_, name, body) => (vars[name] && blocks[name] !== false ? body : ''))
    .replace(/\{(\w+)\}/g, (all, name) => (name in vars ? String(vars[name]) : all))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export const templateFor = (store) => config.message?.templates?.[store]?.trim() || DEFAULT_TEMPLATE;

export function formatOffer(o) {
  // mensagem com vários produtos, sem preço legível ou editada por você: sai como está
  // limpa também as copiadas que já estavam na fila; texto que você editou não é mexido
  if (o.text && !o.templated) return o.clone && !o.edited ? stripPromo(o.text) : o.text;
  return renderTemplate(templateFor(o.store), templateVars(o), config.message?.blocks);
}
