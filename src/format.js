import { config } from './config.js';

const brl = (n) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const STORE_EMOJI = { Shopee: '🧡', 'Mercado Livre': '💛', Shein: '🖤', Amazon: '📦' };

export function formatOffer(o) {
  if (o.text) return o.text; // oferta copiada de grupo: mantém o texto original com seus links
  const lines = [];
  lines.push(`🔥 *${o.title.slice(0, 120)}*`);
  lines.push(`${STORE_EMOJI[o.store] || '🛍️'} ${o.store}`);
  lines.push('');
  if (o.oldPrice && o.price && o.oldPrice > o.price) lines.push(`~De ${brl(o.oldPrice)}~`);
  if (o.price) lines.push(`✅ *Por ${brl(o.price)}*${o.discount ? ` (${o.discount}% OFF)` : ''}`);
  if (o.installments?.count > 1 && o.installments.value) {
    lines.push(`💳 em até ${o.installments.count}x de ${brl(o.installments.value)}${o.installments.noInterest ? ' sem juros' : ''}`);
  }
  if (o.couponPrice && o.price && o.couponPrice < o.price) lines.push(`🏷️ *${brl(o.couponPrice)} com cupom*`);
  if (o.coupon) lines.push(`🎟️ Cupom: *${o.coupon}*`);
  lines.push('');
  lines.push(`🛒 Compre aqui: ${o.link}`);
  if (config.message?.footer) {
    lines.push('');
    lines.push(`_${config.message.footer}_`);
  }
  return lines.join('\n');
}
