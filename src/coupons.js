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
const NOT_CODE = new Set(['CUPOM', 'CUPONS', 'FRETE', 'GRATIS', 'GRÁTIS', 'DESCONTO', 'LINK', 'AQUI', 'ABAIXO', 'APLICAR', 'ATIVAR', 'RESGATE', 'RESGATAR', 'NOVO', 'NOVOS', 'MELI', 'LOJA', 'SITE', 'VALOR', 'HOJE', 'MERCADO', 'LIVRE', 'SHOPEE', 'AMAZON', 'MAGALU', 'MAGAZINE', 'LUIZA', 'PARA', 'TODOS', 'TODO', 'LIBERADO', 'LIBERADOS', 'ATIVO', 'ATIVOS', 'EXCLUSIVO', 'URGENTE', 'CORRE', 'VOLTOU', 'CODIGO']);

/**
 * Acha códigos de cupom no texto: "Use o Cupom: TODOSITE2111", "CUPOM *ABC10*",
 * "🎟️ cupom de R$20: XYZ20", "Código: ABC10" (se a mensagem falar de cupom). Só considera códigos em maiúsculas com 4+ caracteres e
 * pelo menos uma letra, na mesma linha da palavra "cupom".
 */
export function extractCoupons(text) {
  const codes = new Set();
  const word = /cupo[mn]/i.test(text || '') ? /cupo[mn]|c[oó]digos?(?!\s+d[eo]\s+(?:produto|barras))/i : /cupo[mn]/i;
  for (const line of String(text || '').split('\n')) {
    const at = line.search(word);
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

const tidy = (s) => s.replace(/^[^\p{L}\d]+/u, '').replace(/[\s>|•→-]+$/u, '').trim();
const useful = (s) => /%|R\$\s*\d|\boff\b|frete/i.test(s);

/** Linhas da mensagem se ela anuncia cupom logo no começo; null se não, ou se é oferta de produto. */
function noticeLines(text) {
  const lines = String(text || '').replace(URL_RE, ' ').split('\n').map((l) => l.replace(/[*_~`]/g, '').trim()).filter(Boolean);
  if (!/cupo[mn]/i.test(lines.slice(0, 2).join(' '))) return null;
  // linha de preço ("De R$ 200", "Por: R$ 99", "R$ 99 no pix"): é oferta de produto com cupom
  if (lines.some((l) => /^[^\p{L}\d]*(?:(?:de|por)\s*:?\s*)?R\$\s*\d[\d.,]*\s*(?:$|no pix|[àa] vista|em \d|[^\p{L}\d\s])/iu.test(l) || /^[^\p{L}\d]*(?:de|por)\s*:?\s*R\$/iu.test(l))) return null;
  return lines;
}

/** Cupom sem código, resgatado na página ("CUPOM SHOPEE LIBERADO / R$ 20 OFF acima de R$ 99"): o que ele dá, ou null. */
export function parseLinkCoupon(text) {
  const lines = noticeLines(text);
  if (!lines || extractCoupons(lines.slice(1).join('\n')).length) return null;
  const good = lines.filter((l) => /\d\s*%|R\$\s*\d[\d.,]*\s*(?:off\b|de\s+desconto)|frete\s+gr[áa]tis/i.test(l));
  return good.length ? good.slice(0, 2).map(tidy).join(' · ').slice(0, 110) : null;
}

/** Sobra alguma linha que não é cupom, regra nem chamada para o link: provavelmente o nome de um produto. */
export function namesProduct(text) {
  return (noticeLines(text) || []).slice(1).some((l) => {
    const s = tidy(l);
    return s.length > 8 && !useful(s) && !/cupo[mn]|c[oó]digo|link|app\b|resgat|aproveit|ativ[ae]|corr[ae]|v[áa]lid|acab|limitad|compr[ae]|carrinho|clique|pesquis|sele[cç]ionad|shopee|magalu|magazine|mercado\s+livre/i.test(s);
  });
}

/**
 * Aviso de cupom: a mensagem anuncia o código, não um produto ("CUPOM NO MERCADO LIVRE 🚨 /
 * Código: ABC30 / 30% OFF limitado a R$ 60"). Retorna [{ code, benefit }] ou null.
 */
export function parseCouponNotice(text) {
  const lines = noticeLines(text);
  if (!lines) return null;
  const at = new Map(); // linha → código
  for (const code of extractCoupons(lines.join('\n'))) {
    const i = lines.findIndex((l) => tokenRe(code).test(l));
    // palavra em maiúsculas na chamada ("CUPOM RELÂMPAGO") não é código
    if (i >= 0 && !at.has(i) && (i > 0 || /\d/.test(code) || /:\s*\S+$/.test(lines[0]))) at.set(i, code);
  }
  if (!at.size) return null;
  return [...at].map(([i, code]) => {
    const after = tidy(lines[i].slice(lines[i].search(tokenRe(code)) + code.length));
    const next = [];
    for (let k = i + 1; k < lines.length && !at.has(k) && next.length < 2; k++) if (useful(lines[k])) next.push(tidy(lines[k]));
    const prev = i > 1 && !at.has(i - 1) && useful(lines[i - 1]) ? tidy(lines[i - 1]) : '';
    const before = tidy(lines[i].slice(0, lines[i].search(tokenRe(code))).replace(/(?:use\s+)?(?:o\s+)?(?:cupo[mn]s?|c[oó]digos?)\s*:?\s*$/i, ''));
    const benefit = useful(after) ? after : next.length ? next.join(' · ') : useful(before) ? before : prev;
    return { code, benefit: benefit.slice(0, 120) };
  });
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
