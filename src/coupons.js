// Validação dos cupons das ofertas copiadas de outros grupos (Configurações → Cupons).
// O robô não procura cupom na loja: só confere o que veio na mensagem.
//  - público ou liberado (lista `keep`)          → continua na mensagem
//  - nominal de outro afiliado (lista `replace`) → vira o seu cupom da mesma loja (`mine`)
//  - de programa exclusivo (lista `remove`, ou linha com uma `exclusiveWords`) → sai da mensagem
//  - sem regra: depende de `stores[loja].unknown`: manter, remover ou revisar (vai para Barradas)
import { config } from './config.js';

export const COUPON_STORES = ['Mercado Livre', 'Shopee', 'Amazon', 'Magalu'];
export const UNKNOWN_ACTIONS = ['keep', 'remove', 'review'];

export function couponRules() {
  const r = config.couponRules || {};
  const list = (v) => (Array.isArray(v) ? v : []);
  const stores = {};
  const mine = {};
  for (const s of COUPON_STORES) {
    mine[s] = r.mine?.[s] || '';
    const st = r.stores?.[s] || {};
    stores[s] = {
      unknown: UNKNOWN_ACTIONS.includes(st.unknown) ? st.unknown : 'keep',
      exclusiveWords: list(st.exclusiveWords),
    };
  }
  return { mine, keep: list(r.keep), replace: list(r.replace), remove: list(r.remove), stores };
}

export const cleanCode = (c) => String(c || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 30);
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const tokenRe = (code) => new RegExp(`(?<![A-Za-z0-9-])${escRe(code)}(?![A-Za-z0-9-])`, 'g');
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const URL_RE = /https?:\/\/[^\s<>"']+/gi;
const hasUrl = (l) => /https?:\/\//.test(l);

// Palavras em maiúsculas que aparecem perto de "cupom" mas não são código.
const NOT_CODE = new Set(['CUPOM', 'CUPONS', 'FRETE', 'GRATIS', 'GRÁTIS', 'DESCONTO', 'LINK', 'AQUI', 'ABAIXO', 'APLICAR', 'ATIVAR', 'RESGATE', 'RESGATAR', 'NOVO', 'NOVOS', 'MELI', 'LOJA', 'SITE', 'VALOR', 'HOJE']);

/**
 * Acha códigos de cupom no texto: "Use o Cupom: TODOSITE2111", "CUPOM *ABC10*",
 * "🎟️ cupom de R$20: XYZ20". Só considera códigos em maiúsculas com 4+ caracteres e
 * pelo menos uma letra, na mesma linha da palavra "cupom".
 */
export function extractCoupons(text) {
  const codes = new Set();
  for (const line of String(text || '').split('\n')) {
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

/** Estado de um código nas listas: 'mine' | 'remove' | 'keep' | 'replace' | null. */
export function couponKind(code) {
  const r = couponRules();
  const c = cleanCode(code);
  if (Object.values(r.mine).map(cleanCode).includes(c)) return 'mine';
  return ['remove', 'keep', 'replace'].find((k) => r[k].includes(c)) || null;
}

/** Classifica um cupom da loja `store`. `line` = a linha da mensagem em que ele veio. */
export function classifyCoupon(code, store, line = '') {
  const r = couponRules();
  const mine = cleanCode(r.mine[store]);
  const listed = couponKind(code);
  if (listed === 'mine') return { kind: 'mine', action: 'keep' };
  if (listed === 'remove') return { kind: 'exclusive', action: 'remove' };
  if (listed === 'keep') return { kind: 'public', action: 'keep' };
  // nunca vai comissão para outro: sem um cupom seu na loja, o dele é apagado
  if (listed === 'replace') return mine ? { kind: 'nominal', action: 'replace', to: mine } : { kind: 'nominal', action: 'remove' };
  const st = r.stores[store];
  const text = norm(line);
  if (st?.exclusiveWords.some((w) => norm(w).trim() && text.includes(norm(w).trim()))) return { kind: 'exclusive', action: 'remove' };
  return { kind: 'unknown', action: st?.unknown || 'keep' };
}

/**
 * Aplica as regras ao texto de uma oferta.
 * Retorna { text, coupons, changes: [{ code, kind, action, to? }], review: [códigos], priceLost }.
 * `priceLost`: uma linha apagada tinha preço (o preço anunciado dependia do cupom).
 */
export function applyCouponRules(text, store) {
  const r = couponRules();
  let out = String(text || '');
  const listed = [...r.replace, ...r.remove].filter((c) => c && tokenRe(c).test(out));
  const codes = [...new Set([...extractCoupons(out), ...listed])];
  const changes = [];
  const review = [];
  let priceLost = false;
  for (const code of codes) {
    const line = out.split('\n').find((l) => tokenRe(code).test(l));
    if (line === undefined) continue; // a linha já saiu junto com outro cupom
    const d = classifyCoupon(code, store, line);
    changes.push({ code, ...d });
    if (d.action === 'review') review.push(code);
    if (d.action === 'replace') out = out.replace(tokenRe(code), d.to);
    if (d.action === 'remove') {
      out = out
        .split('\n')
        .flatMap((l) => {
          if (!tokenRe(code).test(l)) return [l];
          if (hasUrl(l)) return [l.replace(tokenRe(code), '')]; // não apaga o link junto
          if (/R\$\s*\d/.test(l)) priceLost = true;
          return [];
        })
        .join('\n');
    }
  }
  out = out.replace(/\n{3,}/g, '\n\n').trim();
  // cupons que continuam na mensagem (inclusive o seu, depois da troca)
  const kept = changes.filter((c) => c.action !== 'remove').map((c) => c.to || c.code);
  return { text: out, coupons: [...new Set(kept)], changes, review, priceLost };
}

/** Troca (ou põe) o cupom num texto pronto, quando você edita a oferta no painel. */
export function setCouponInText(text, oldCode, newCode, link) {
  let lines = String(text).split('\n');
  if (oldCode && lines.some((l) => tokenRe(oldCode).test(l))) {
    lines = lines.flatMap((l) => {
      if (!tokenRe(oldCode).test(l)) return [l];
      if (newCode) return [l.replace(tokenRe(oldCode), newCode)];
      return hasUrl(l) ? [l.replace(tokenRe(oldCode), '')] : [];
    });
  } else if (newCode) {
    const at = lines.findIndex((l) => link && l.includes(link));
    lines.splice(at < 0 ? lines.length : at, 0, `🎟 Use o cupom: ${newCode}`, '');
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
