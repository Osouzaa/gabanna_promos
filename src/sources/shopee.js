// Shopee Affiliate Open API (Brasil) — busca ofertas e já devolve o link de afiliado (offerLink).
// Credenciais: affiliate.shopee.com.br > Open API (App ID + Secret).
import crypto from 'node:crypto';
import { config } from '../config.js';
import { enqueue } from '../db.js';
import { checkFilters } from '../filters.js';
import { rememberMine } from '../affiliate.js';

const ENDPOINT = 'https://open-api.affiliate.shopee.com.br/graphql';

async function gql(query, variables = {}) {
  const { appId, secret } = config.shopee;
  const payload = JSON.stringify({ query, variables });
  const ts = Math.floor(Date.now() / 1000);
  const signature = crypto.createHash('sha256').update(`${appId}${ts}${payload}${secret}`).digest('hex');
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `SHA256 Credential=${appId}, Timestamp=${ts}, Signature=${signature}`,
    },
    body: payload,
    signal: AbortSignal.timeout(30000),
  });
  const json = await res.json();
  if (json.errors?.length) throw new Error(`Shopee API: ${JSON.stringify(json.errors[0])}`);
  return json.data;
}

const OFFERS_QUERY = `
query Offers($keyword: String, $sortType: Int, $page: Int, $limit: Int) {
  productOfferV2(keyword: $keyword, sortType: $sortType, page: $page, limit: $limit) {
    nodes {
      itemId productName imageUrl price priceMin priceMax priceDiscountRate
      commissionRate sales ratingStar shopName offerLink
    }
  }
}`;

/** Gera link de afiliado curto para qualquer URL da Shopee. */
export async function shopeeShortLink(originUrl) {
  const data = await gql(
    `mutation Link($url: String!) { generateShortLink(input: { originUrl: $url }) { shortLink } }`,
    { url: originUrl },
  );
  return rememberMine(data.generateShortLink.shortLink);
}

/** A API às vezes responde "System Error": tenta de novo e, por fim, com a ordem por relevância. */
async function searchKeyword(keyword) {
  const tries = [[2, 0], [2, 3000], [1, 3000]]; // [ordem, espera]: 2 = mais vendidos, 1 = relevância
  for (const [i, [sortType, wait]] of tries.entries()) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try {
      const data = await gql(OFFERS_QUERY, { keyword, sortType, page: 1, limit: 30 });
      if (i) console.log(`[shopee] "${keyword}" respondeu na tentativa ${i + 1} (ordem ${sortType})`);
      return data.productOfferV2.nodes;
    } catch (err) {
      if (!/System Error/.test(err.message) || i === tries.length - 1) throw err;
    }
  }
}

export async function collectShopee() {
  const s = config.shopee;
  if (!s.enabled || !s.appId || !s.secret) return 0;
  let added = 0;
  for (const keyword of s.keywords) {
    try {
      for (const p of await searchKeyword(keyword)) {
        const discount = Number(p.priceDiscountRate) || 0;
        const commission = Number(p.commissionRate) || 0;
        const rating = Number(p.ratingStar) || 0;
        if (discount < s.minDiscount) continue;
        if (commission < s.minCommissionRate) continue;
        if ((p.sales || 0) < s.minSales) continue;
        if (rating && rating < s.minRating) continue;

        const price = Number(p.priceMin || p.price);
        if (checkFilters({ title: p.productName, price, discountPct: discount })) continue; // filtros do painel
        const oldPrice = discount > 0 && discount < 100 ? price / (1 - discount / 100) : null;
        const ok = enqueue({
          key: `shopee:${p.itemId}`,
          store: 'Shopee',
          title: p.productName,
          price,
          oldPrice,
          discount,
          imageUrl: p.imageUrl,
          link: p.offerLink,
          // pontua desconto + comissão + popularidade
          score: discount + commission * 200 + Math.log10((p.sales || 0) + 1) * 5,
          manual: false,
        });
        if (ok) {
          rememberMine(p.offerLink);
          added++;
        }
      }
    } catch (err) {
      console.error(`[shopee] erro buscando "${keyword}":`, err.message);
    }
    await new Promise((r) => setTimeout(r, 1500)); // respeita limite de requisições
  }
  console.log(`[shopee] ${added} novas ofertas na fila`);
  return added;
}
