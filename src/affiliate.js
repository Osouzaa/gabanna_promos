// Trava de comissão: nenhum post sai com link de loja que não tenha a SUA identificação.
//   - Mercado Livre: meli.la gerado pela sua sessão, ou endereço com o seu matt_word/matt_tool.
//   - Amazon: endereço com a sua tag. Magalu: a sua loja Parceiro Magalu.
//   - Shopee: o link curto não mostra de quem é, então só vale o que a SUA conta gerou (fica anotado).
//   - Outras lojas: não há como confirmar.
// O que não passa vai para "Barradas", onde dá para conferir e postar mesmo assim.
import { config } from './config.js';
import { kvGet, kvSet, kvDel, kvList, isReady } from './store.js';
import { isMlUrl, myMlParams, resolveUrl, ml } from './sources/mercadolivre.js';
import { isGeneratedLink, generatedParams } from './sources/mlgerador.js';
import { detectStore, magaluStoreId } from './sources/manual.js';

const PREFIX = 'mine:';
const KEEP_DAYS = 60;
const mine = new Map(); // link que a sua conta gerou → quando

/** Anota um link gerado pela sua conta (Shopee) ou conferido como seu (meli.la). */
export function rememberMine(link) {
  if (!link || mine.has(link)) return link;
  mine.set(link, Date.now());
  if (isReady()) kvSet(PREFIX + link, Date.now());
  return link;
}

/**
 * Ao ligar: carrega os links anotados. Na primeira vez, aproveita os da Shopee que já estavam no
 * robô: os automáticos (busca, grupos e avisos de cupom) sempre vieram da API da sua conta.
 */
export async function initAffiliate({ offers = [], coupons = [] } = {}) {
  for (const { k, v } of await kvList(PREFIX)) {
    if (Date.now() - Number(v) > KEEP_DAYS * 864e5) kvDel(k);
    else mine.set(k.slice(PREFIX.length), Number(v));
  }
  if (await kvGet('affiliate:seeded')) return;
  const isShopee = (url) => storeOf(url) === 'Shopee';
  for (const o of offers.filter((x) => !x.manual)) for (const url of [o.link, ...urlsIn(o.text)]) if (isShopee(url)) rememberMine(url);
  for (const c of coupons) if (isShopee(c.noticeLink)) rememberMine(c.noticeLink);
  kvSet('affiliate:seeded', true);
}

const urlsIn = (text) => (String(text || '').match(/https?:\/\/[^\s<>"']+/gi) || []).map((u) => u.replace(/[*_~.,;:!?)\]]+$/, ''));

function storeOf(url) {
  try {
    return detectStore(url);
  } catch {
    return null;
  }
}

/** O endereço leva a sua identificação do Mercado Livre? */
function hasMyMlParams(url) {
  const q = new URL(url).searchParams;
  const same = (params, k) => {
    const want = params.find(([name]) => name === k)?.[1];
    return !want || (q.get(k) || '').toLowerCase() === want.toLowerCase();
  };
  return [ml.params, generatedParams()].some((p) => p?.some(([k]) => k === 'matt_word' || k === 'matt_tool') && same(p, 'matt_word') && same(p, 'matt_tool'));
}

/** Um meli.la colado por você: abre e confere de quem é. */
export async function ownsMeliLink(url) {
  if (isGeneratedLink(url) || mine.has(url)) return true;
  try {
    if (!hasMyMlParams(await resolveUrl(url))) return false;
    rememberMine(url);
    return true;
  } catch {
    return false;
  }
}

/** Por que esse link não garante a sua comissão, ou null se é seu. */
export function linkProblem(url) {
  const store = storeOf(url);
  if (!store) return 'Link inválido';
  const u = new URL(url);
  if (mine.has(url)) return null;
  if (store === 'Mercado Livre') {
    if (u.hostname === 'meli.la') return isGeneratedLink(url) ? null : 'O meli.la não foi gerado pela sua conta';
    if (isMlUrl(url) && hasMyMlParams(url)) return null;
    return myMlParams() ? 'O link do Mercado Livre está sem a sua identificação' : 'O link do Mercado Livre está sem a sua identificação: confira o gerador em Conexões';
  }
  if (store === 'Amazon') {
    if (!config.amazon.tag) return 'Link da Amazon: falta a sua tag em Conexões';
    return /(^|\.)amazon\.[a-z.]+$/.test(u.hostname) && u.searchParams.get('tag') === config.amazon.tag ? null : 'O link da Amazon está sem a sua tag';
  }
  if (store === 'Magalu') {
    const id = magaluStoreId();
    if (!id) return 'Link da Magalu: falta a sua loja Parceiro Magalu em Conexões';
    return /(^|\.)magazinevoce\.com\.br$/.test(u.hostname) && u.pathname.split('/')[1]?.toLowerCase() === id ? null : 'O link da Magalu não é da sua loja';
  }
  if (store === 'Shopee') return config.shopee.appId && config.shopee.secret ? 'O link da Shopee não foi gerado pela sua conta' : 'Link da Shopee: falta conectar a sua conta em Conexões';
  return `Não dá para confirmar a comissão nesta loja (${u.hostname})`;
}

/**
 * Confere uma oferta pronta para sair. Retorna null, ou { reason, urls } com os links em dúvida.
 * `offer.affiliateOk` = links que você já liberou em Barradas.
 */
export function affiliateProblem(offer) {
  const ok = offer.affiliateOk || [];
  if (offer.linkRefused && !ok.includes(offer.link)) return { reason: `Sem comissão: o Mercado Livre não gerou o seu link (${offer.linkRefused})`, urls: [offer.link] };
  if (!offer.link && offer.kind !== 'cupom') return { reason: 'Sem comissão: a oferta está sem link', urls: [] };
  // no texto livre só contam as lojas: convite do seu grupo ou rede social no rodapé pode ficar
  const extra = offer.templated ? [] : urlsIn(offer.text).filter((u) => ![null, 'Loja'].includes(storeOf(u)));
  const bad = [...new Set([offer.link, ...extra].filter(Boolean))].filter((u) => !ok.includes(u) && linkProblem(u));
  return bad.length ? { reason: `Sem comissão: ${linkProblem(bad[0])}`, urls: bad } : null;
}
