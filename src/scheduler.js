// Loop automático: busca ofertas e posta respeitando horário, intervalo e limite diário.
import { config } from './config.js';
import { nextOffer, getOffer, markPosted, postedToday, pruneQueue, pruneOld, updateOffer, retryWaitingLinks } from './db.js';
import { filters } from './filters.js';
import { generateMeliLink, geradorStatus, gerador } from './sources/mlgerador.js';
import { ml } from './sources/mercadolivre.js';
import { collectShopee } from './sources/shopee.js';
import { wa, sendOffer, buildLinkPreview } from './whatsapp.js';
import { formatOffer } from './format.js';
import { offerImage, deleteCard } from './card.js';

let lastPost = 0;
let lastSearch = 0;
let busy = false;
let clearedOldWaiting = false;
export const schedulerState = { lastPost: null, lastSearch: null, lastError: null };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (min, max) => min + Math.random() * (max - min);

function inWindow() {
  const h = new Date().getHours();
  return h >= config.posting.startHour && h < config.posting.endHour;
}

const isMeliLa = (url) => /^https?:\/\/meli\.la\//i.test(url || '');

/**
 * Mercado Livre: tenta trocar o link pelo meli.la oficial do portal (abre seu perfil,
 * "Indicado por"). Se o gerador não estiver configurado ou der QUALQUER erro, posta com o
 * link padrão (o link direto do produto com sua identificação matt_word/matt_tool), para
 * nunca deixar de postar. Sempre devolve a oferta.
 */
export async function ensureMeliLink(offer) {
  if (offer.store !== 'Mercado Livre' || isMeliLa(offer.link)) return offer;
  if (!geradorStatus().configured) return fallbackLink(offer);
  try {
    const g = await generateMeliLink(offer.link);
    const text = offer.text ? offer.text.split(offer.link).join(g.short) : offer.text;
    return updateOffer(offer.id, { link: g.short, text, meliCode: g.code, linkType: 'meli', linkError: null }) || offer;
  } catch (err) {
    gerador.fallbacks = (gerador.fallbacks || 0) + 1;
    console.error(`[gerador] falhou em "${offer.title.slice(0, 40)}": ${err.message}. Postando com o link padrão.`);
    return fallbackLink(offer, err.message);
  }
}

/** Link padrão com a identificação ATUAL (a oferta pode ter entrado na fila com uma etiqueta antiga). */
function fallbackLink(offer, error = null) {
  let link = offer.link;
  try {
    const u = new URL(offer.link);
    for (const [k, v] of ml.params || []) u.searchParams.set(k, v);
    link = u.toString();
  } catch {}
  const text = offer.text ? offer.text.split(offer.link).join(link) : offer.text;
  return updateOffer(offer.id, { link, text, linkType: 'padrao', linkError: error }) || offer;
}

/** Posta a próxima da fila, ou a oferta `id` ("postar esta agora"). */
export async function postNext({ force = false, id = null } = {}) {
  const p = config.posting;
  if (wa.status !== 'conectado') return { ok: false, reason: 'WhatsApp desconectado' };
  if (!p.groups.length) return { ok: false, reason: 'Nenhum grupo selecionado' };
  if (!force && postedToday() >= p.maxPerDay) return { ok: false, reason: 'Limite diário atingido' };

  const next = id ? getOffer(id) : nextOffer(filters().priority);
  if (!next) return { ok: false, reason: id ? 'Essa oferta não está mais na fila' : 'Fila vazia' };
  const offer = await ensureMeliLink(next); // meli.la oficial, ou link padrão se o gerador falhar

  const text = formatOffer(offer);
  const { image, card } = await offerImage(offer, config.message.card);
  // "preview": imagem como prévia do link (não enche a galeria); "photo": manda como foto
  const preview = config.message.imageMode !== 'photo'
    ? await buildLinkPreview({ text, link: offer.link, title: offer.title, image })
    : null;
  let sent = 0;
  for (const [i, jid] of p.groups.entries()) {
    try {
      await sendOffer(jid, text, image, preview);
      sent++;
    } catch (err) {
      console.error(`[post] erro no grupo ${jid}:`, err.message);
    }
    if (i < p.groups.length - 1) {
      const [min, max] = p.delayBetweenGroupsSeconds;
      await sleep(rand(min, max) * 1000);
    }
  }
  deleteCard(card);
  markPosted(offer, sent > 0 ? 'ok' : 'erro');
  lastPost = Date.now();
  schedulerState.lastPost = lastPost;
  console.log(`[post] "${offer.title.slice(0, 50)}" enviado para ${sent}/${p.groups.length} grupos`);
  return { ok: sent > 0, offer, sent };
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    pruneQueue(config.clone.maxAgeHours);
    pruneOld(config.coupons.keepDays);
    // filas antigas: ofertas marcadas "aguardando link" (versão anterior) voltam a valer
    if (!clearedOldWaiting) {
      clearedOldWaiting = true;
      retryWaitingLinks();
    }
    const searchMs = config.shopee.searchEveryMinutes * 60e3;
    if (Date.now() - lastSearch >= searchMs) {
      lastSearch = Date.now();
      schedulerState.lastSearch = lastSearch;
      await collectShopee();
    }
    // intervalo com variação de ±20% para parecer menos robótico
    const interval = config.posting.intervalMinutes * 60e3 * rand(0.8, 1.2);
    if (inWindow() && Date.now() - lastPost >= interval) {
      await postNext();
    }
  } catch (err) {
    schedulerState.lastError = err.message;
    console.error('[scheduler]', err);
  } finally {
    busy = false;
  }
}

let timers = [];
export function startScheduler() {
  timers = [setInterval(tick, 60e3), setTimeout(tick, 10e3)];
}

/** Para o loop e espera o post em andamento terminar (até 2 min). */
export async function stopScheduler() {
  timers.forEach(clearTimeout);
  for (let i = 0; busy && i < 120; i++) await sleep(1000);
}
