// Filtros das ofertas automáticas (copiadas de grupos e Shopee). Ofertas que você adiciona
// à mão no painel não passam pelos filtros. Configuração em config.filters (aba Configurações).
import { config } from './config.js';

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const brl = (n) => Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

// Propaganda de quem postou no grupo copiado: nunca pode sair no seu.
const PROMO = [
  /(^|[\s(:*_~])@[a-z0-9._]{3,}/, // @perfil
  /\b(siga|sigam|segue|seguem|acompanhe|acompanhem|curta|curtam)\b.*\b(perfil|pagina|canal|grupo|insta\w*|tiktok|redes?|gente)\b/,
  /\b(nosso|nossa|nossos|meu|minha)\s+(grupos?|perfil|canal|pagina|insta\w*|tiktok|redes?)\b/,
  /\b(entre|entrem|participe|participem|convide|convidem|compartilhe|compartilhem)\b.*\b(grupos?|canal|amig\w*)\b/,
  /^[^a-z0-9]*(instagram|insta|tiktok|telegram|youtube)\s*:/,
];

/** Tira do texto as linhas de propaganda (linha com link fica: o link é o seu). */
export function stripPromo(text) {
  return String(text || '')
    .split('\n')
    .filter((line) => /https?:\/\//.test(line) || !PROMO.some((re) => re.test(norm(line))))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export const FILTER_DEFAULTS = { blockWords: [], requireWords: [], minPrice: 0, maxPrice: 0, minDiscount: 0, onlyWithCoupon: false, priority: 'recent' };

export function filters() {
  return { ...FILTER_DEFAULTS, ...(config.filters || {}) };
}

/**
 * Confere uma oferta: { title, text, price, discountPct, coupon }.
 * Retorna null se pode entrar na fila, ou o motivo de ter sido barrada.
 */
export function checkFilters(o) {
  const f = filters();
  const haystack = ` ${norm(`${o.title || ''} ${o.text || ''}`).replace(/[^a-z0-9]+/g, ' ')} `;
  for (const w of f.blockWords) {
    const word = norm(w).replace(/[^a-z0-9]+/g, ' ').trim();
    if (word && haystack.includes(` ${word} `)) return `Filtro: contém "${w}"`;
  }
  if (f.requireWords?.length) {
    const hit = f.requireWords.some((w) => {
      const word = norm(w).replace(/[^a-z0-9]+/g, ' ').trim();
      return word && haystack.includes(` ${word} `);
    });
    if (!hit) return `Filtro: não tem nenhuma das palavras obrigatórias (${f.requireWords.slice(0, 3).join(', ')}${f.requireWords.length > 3 ? '...' : ''})`;
  }
  if (f.minPrice > 0 && o.price && o.price < f.minPrice) return `Filtro: preço ${brl(o.price)} abaixo do mínimo ${brl(f.minPrice)}`;
  if (f.maxPrice > 0 && o.price && o.price > f.maxPrice) return `Filtro: preço ${brl(o.price)} acima do máximo ${brl(f.maxPrice)}`;
  // desconto desconhecido (mensagem sem "De R$") não é barrado
  if (f.minDiscount > 0 && o.discountPct != null && o.discountPct < f.minDiscount) return `Filtro: desconto ${o.discountPct}% abaixo do mínimo ${f.minDiscount}%`;
  if (f.onlyWithCoupon && !o.coupon) return 'Filtro: sem cupom';
  return null;
}
