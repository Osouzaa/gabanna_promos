// Sequência de lojas: "3 Shopee, depois 5 Mercado Livre, e recomeça".
// A configuração fica em config.posting.sequence; o ponto em que a rodada está fica no banco,
// para continuar de onde parou depois de reiniciar.
import { config } from './config.js';
import { kvGet, kvSet } from './store.js';
import { COUPON_STORES } from './coupons.js';

const KEY = 'posting:seq';
export const MAX_STEPS = 12;
export const MAX_COUNT = 50;

let position = { i: 0, n: 0 }; // etapa atual e quantas já saíram nela

export async function initSequence() {
  const p = await kvGet(KEY);
  position = { i: Number(p?.i) || 0, n: Number(p?.n) || 0 };
}

const validStep = (s) => COUPON_STORES.includes(s?.store) && Number.isInteger(s.count) && s.count >= 1 && s.count <= MAX_COUNT;

/** Etapas em uso (vazio = desligada). Ignora o que estiver errado na configuração avançada. */
export function activeSteps() {
  const s = config.posting.sequence;
  return s?.enabled && Array.isArray(s.steps) ? s.steps.filter(validStep) : [];
}

/** Posição atual, já corrigida se as etapas mudaram por fora. */
export function sequencePosition(steps = activeSteps()) {
  const { i, n } = position;
  return steps[i] && n < steps[i].count ? { i, n } : { i: 0, n: 0 };
}

/** Confere o que veio do painel. Lança erro com texto para o usuário. */
export function parseSequence(body) {
  const steps = (Array.isArray(body?.steps) ? body.steps : []).map((s) => ({ store: String(s?.store || ''), count: Number(s?.count) }));
  if (steps.length > MAX_STEPS) throw new Error(`Use no máximo ${MAX_STEPS} etapas.`);
  if (!steps.every(validStep)) throw new Error(`Cada etapa precisa de uma loja e de uma quantidade de 1 a ${MAX_COUNT}.`);
  if (body?.enabled && !steps.length) throw new Error('Adicione pelo menos uma etapa para ligar a sequência.');
  return { enabled: !!body?.enabled, steps };
}

/** Uma sequência nova começa da primeira etapa. */
export function restartSequence() {
  position = { i: 0, n: 0 };
  kvSet(KEY, position);
}

/** Etapa em que uma oferta dessa loja entra, a partir da posição atual (as sem oferta são puladas). */
function advance(steps, pos, store) {
  for (let k = 0; k <= steps.length; k++) {
    const i = (pos.i + k) % steps.length;
    if (steps[i].store !== store) continue;
    const n = (k ? 0 : pos.n) + 1;
    return n >= steps[i].count ? { i: (i + 1) % steps.length, n: 0 } : { i, n };
  }
  return pos; // loja fora da sequência: não mexe na rodada
}

/** Chamada depois que uma oferta automática saiu de verdade. */
export function countPosted(store) {
  const steps = activeSteps();
  if (!steps.length) return;
  position = advance(steps, sequencePosition(steps), store);
  kvSet(KEY, position);
}

const jumpsAhead = (o) => !!(o.pinnedAt || o.manual);

/**
 * Reordena a fila pela sequência. As do topo e as adicionadas à mão continuam na frente e não
 * contam. Loja sem oferta é pulada; loja fora da sequência só sai quando acabam as outras.
 */
export function orderBySequence(list, steps = activeSteps(), pos = sequencePosition(steps)) {
  if (!steps.length) return list;
  const out = list.filter(jumpsAhead);
  const byStore = Object.fromEntries(steps.map((s) => [s.store, []]));
  const others = [];
  for (const o of list) if (!jumpsAhead(o)) (byStore[o.store] || others).push(o);
  const next = Object.fromEntries(Object.keys(byStore).map((s) => [s, 0]));
  for (;;) {
    let k = 0;
    while (k < steps.length && next[steps[(pos.i + k) % steps.length].store] >= byStore[steps[(pos.i + k) % steps.length].store].length) k++;
    if (k === steps.length) break;
    const { store } = steps[(pos.i + k) % steps.length];
    out.push(byStore[store][next[store]++]);
    pos = advance(steps, pos, store);
  }
  return [...out, ...others];
}

export const countsInSequence = (o) => !jumpsAhead(o);
