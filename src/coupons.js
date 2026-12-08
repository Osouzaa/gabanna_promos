// Regras de cupom das ofertas copiadas de outros grupos (aba Configurações → Cupons).
//  - mine:    seu cupom nominal em cada loja (ex.: Mercado Livre → CARLA10)
//  - replace: cupons nominais de OUTROS afiliados: viram o seu cupom da mesma loja
//  - remove:  cupons que nunca podem sair no seu grupo (ex.: programa exclusivo de aceleração):
//             a linha com o cupom é apagada da mensagem
// Cupom que não está em nenhuma lista continua como veio (cupom público da loja).
import { config } from './config.js';

export const COUPON_STORES = ['Mercado Livre', 'Shopee', 'Amazon'];
export const COUPON_DEFAULTS = { mine: { 'Mercado Livre': '', Shopee: '', Amazon: '' }, replace: [], remove: [] };

export function couponRules() {
  const r = config.couponRules || {};
  return {
    mine: { ...COUPON_DEFAULTS.mine, ...(r.mine || {}) },
    replace: Array.isArray(r.replace) ? r.replace : [],
    remove: Array.isArray(r.remove) ? r.remove : [],
  };
}

export const cleanCode = (c) => String(c || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 30);
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tokenRe = (code) => new RegExp(`(?<![A-Za-z0-9-])${escRe(code)}(?![A-Za-z0-9-])`, 'g');

/** Estado de um código nas regras: 'replace' | 'remove' | 'mine' | null. */
export function couponKind(code) {
  const r = couponRules();
  const c = cleanCode(code);
  if (r.remove.includes(c)) return 'remove';
  if (r.replace.includes(c)) return 'replace';
  if (Object.values(r.mine).map(cleanCode).includes(c)) return 'mine';
  return null;
}

/**
 * Aplica as regras ao texto de uma oferta da loja `store`.
 * Retorna { text, changes: [{ code, action: 'replace'|'remove', to? }] }.
 * Cupom de outro afiliado sem um cupom seu cadastrado para a loja é apagado (nunca vai a comissão de outro).
 */
export function applyCouponRules(text, store) {
  const r = couponRules();
  const mine = cleanCode(r.mine[store]);
  const changes = [];
  let out = String(text || '');
  for (const code of r.replace) {
    if (!code || !tokenRe(code).test(out)) continue;
    if (mine) {
      out = out.replace(tokenRe(code), mine);
      changes.push({ code, action: 'replace', to: mine });
    } else {
      out = dropLinesWith(out, code);
      changes.push({ code, action: 'remove' });
    }
  }
  for (const code of r.remove) {
    if (!code || !tokenRe(code).test(out)) continue;
    out = dropLinesWith(out, code);
    changes.push({ code, action: 'remove' });
  }
  return { text: out.replace(/\n{3,}/g, '\n\n').trim(), changes };
}

function dropLinesWith(text, code) {
  return text
    .split('\n')
    .filter((l) => !tokenRe(code).test(l))
    .join('\n');
}
