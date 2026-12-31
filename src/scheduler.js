// Loop automático: busca ofertas e posta respeitando horário, intervalo e limite diário.
import fs from 'node:fs';
import { config } from './config.js';
import { nextOffer, getOffer, markPosted, removeFromQueue, postedToday, pruneQueue, pruneOld, updateOffer, retryWaitingLinks, isExpired, inFlight, blockQueued, orderedQueue, scheduledOffers, getHistory } from './db.js';
import { filters } from './filters.js';
import { generateMeliLink, geradorStatus, gerador } from './sources/mlgerador.js';
import { myMlParams, productPhoto } from './sources/mercadolivre.js';
import { collectShopee } from './sources/shopee.js';
import { wa, sendOffer, buildLinkPreview, notifyOwner } from './whatsapp.js';
import { formatOffer, formatForGroup, groupAccepts, groupOpen } from './format.js';
import { emit, offerSummary } from './events.js';
import { autoPublishInstagram, instagramAuto, stageInstagramImage, publicUrl } from './instagram.js';
import { affiliateProblem } from './affiliate.js';
import { trackOffer } from './clicks.js';
import { offerImage, deleteCard } from './card.js';
import { noteSent } from './sources/coupon-feed.js';
import { activeSteps, orderBySequence, countPosted, countsInSequence } from './sequence.js';

let lastPost = 0;
let lastSearch = 0;
let busy = false;
let sending = false; // um envio por vez (o automático e o "postar agora" do painel)
let draw = Math.random(); // sorteio do intervalo, refeito a cada post
const startedAt = Date.now();
let clearedOldWaiting = false;
export const schedulerState = { lastPost: null, lastSearch: null, lastError: null, lastTick: null, lastReason: null };

const COUPON_GAP_MS = 5000; // respiro mínimo entre o último post e um cupom que acabou de chegar
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (min, max) => min + Math.random() * (max - min);

function inWindow() {
  const h = new Date().getHours();
  return h >= config.posting.startHour && h < config.posting.endHour;
}

const isMeliLa = (url) => /^https?:\/\/meli\.la\//i.test(url || '');

/**
 * Mercado Livre: tenta trocar o link pelo meli.la oficial do portal (abre seu perfil,
 * "Indicado por"). Se o gerador não estiver configurado ou falhar (sessão, internet), usa o
 * link padrão: o link direto do produto com sua identificação matt_word/matt_tool. Quando o
 * portal recusa o produto (pausado, fora do programa), marca `linkRefused`.
 * Sempre devolve a oferta; quem decide se ela sai é a trava de comissão (affiliate.js).
 */
export async function ensureMeliLink(offer) {
  if (offer.linkFinal || offer.store !== 'Mercado Livre' || isMeliLa(offer.link)) return offer;
  if (!geradorStatus().configured) {
    notifyOwner('gerador', '⚠️ O gerador de links do Mercado Livre não está conectado: as ofertas do ML estão saindo com o link padrão (sem "Indicado por").\n\nAbra o painel → Configurações → Mercado Livre e cole o cURL do createLink.');
    return fallbackLink(offer);
  }
  try {
    const g = await generateMeliLink(offer.link);
    const text = offer.text ? offer.text.split(offer.link).join(g.short) : offer.text;
    return updateOffer(offer.id, { link: g.short, text, meliCode: g.code, linkType: 'meli', linkError: null, linkRefused: null }) || offer;
  } catch (err) {
    if (err.refused) {
      console.log(`[gerador] o portal recusou "${offer.title.slice(0, 40)}": ${err.message}`);
      return fallbackLink(offer, err.message, err.message);
    }
    gerador.fallbacks = (gerador.fallbacks || 0) + 1;
    console.error(`[gerador] falhou em "${offer.title.slice(0, 40)}": ${err.message}. Postando com o link padrão.`);
    notifyOwner('gerador', `⚠️ O gerador de links do Mercado Livre falhou: ${err.message}.\n\nAs ofertas do ML estão saindo com o link padrão. Se a sessão expirou, abra o painel → Configurações → Mercado Livre e cole o cURL do createLink de novo.`);
    return fallbackLink(offer, err.message);
  }
}

/** Oferta do ML sem foto (a mensagem do grupo veio sem): busca a foto do produto pelo seu meli.la. */
async function ensurePhoto(offer) {
  const hasPhoto = offer.imageUrl || (offer.imagePath && fs.existsSync(offer.imagePath));
  if (hasPhoto || offer.kind === 'cupom' || offer.store !== 'Mercado Livre' || !isMeliLa(offer.link)) return offer;
  try {
    const imageUrl = await productPhoto(offer.link, offer.key?.replace(/^ml:/, ''));
    if (imageUrl) return updateOffer(offer.id, { imagePath: null, imageUrl }) || offer;
    console.log(`[post] sem foto do produto: "${offer.title.slice(0, 40)}"`);
  } catch (err) {
    console.error('[post] não buscou a foto:', err.message);
  }
  return offer;
}

/** Link padrão com a identificação ATUAL (a oferta pode ter entrado na fila com uma etiqueta antiga). */
function fallbackLink(offer, error = null, refused = null) {
  let link = offer.link;
  try {
    const u = new URL(offer.link);
    for (const [k, v] of myMlParams() || []) u.searchParams.set(k, v);
    link = u.toString();
  } catch {}
  const text = offer.text ? offer.text.split(offer.link).join(link) : offer.text;
  return updateOffer(offer.id, { link, text, linkType: 'padrao', linkError: error, linkRefused: refused }) || offer;
}

/** Ordem de saída: no modo "receber e já enviar" é a ordem de chegada. */
export const queueMode = () => (config.posting.instant ? 'fifo' : filters().priority);

/** A fila na ordem em que vai sair, já com a sequência de lojas (se estiver ligada). */
export const outgoingQueue = () => orderBySequence(orderedQueue(queueMode()));

/** Quando sai o próximo post automático (estimativa para o painel), ou null. */
export function nextPostAt() {
  if (config.posting.paused || !inWindow()) return null;
  return Math.max(Date.now(), lastPost + intervalMs());
}

/** Espera entre um post e outro. */
function intervalMs() {
  const p = config.posting;
  if (p.instant) return (Number(p.instantIntervalSeconds) || 40) * 1000;
  // intervalo aleatório entre o mínimo e o máximo; sem máximo, varia ±20% (menos robótico)
  const max = Number(p.intervalMaxMinutes) || 0;
  const minutes = max > p.intervalMinutes ? p.intervalMinutes + (max - p.intervalMinutes) * draw : p.intervalMinutes * (0.8 + 0.4 * draw);
  return minutes * 60e3;
}

/**
 * Próxima da fila. Com a sequência de lojas ligada, é ela que manda; senão, respeita a divisão por loja (posting.storeShare, em %): as do topo e as
 * adicionadas à mão passam na frente; das outras, sai a da loja que está mais abaixo da meta hoje.
 */
export function pickNext() {
  if (activeSteps().length) return outgoingQueue()[0];
  const share = Object.entries(config.posting.storeShare || {}).filter(([, v]) => Number(v) > 0);
  const first = nextOffer(queueMode());
  if (!share.length || !first || first.pinnedAt || first.manual) return first;
  const start = new Date().setHours(0, 0, 0, 0);
  const today = getHistory().filter((h) => h.postedAt >= start && h.result === 'ok');
  const total = share.reduce((n, [, v]) => n + Number(v), 0);
  const deficit = Object.fromEntries(share.map(([store, v]) => [store, Number(v) / total - today.filter((h) => h.store === store).length / (today.length || 1)]));
  // loja fora da divisão só sai quando não há nenhuma das outras (a ordenação mantém a ordem da fila)
  return orderedQueue(queueMode()).sort((a, b) => (deficit[b.store] ?? -2) - (deficit[a.store] ?? -2))[0];
}

/** Grupos de destino que recebem essa loja agora (cada um pode aceitar só algumas lojas, estar pausado ou ter horário). */
const openFor = (o) => config.posting.groups.filter((jid) => groupAccepts(jid, o.store) && groupOpen(jid));

/** Post de cupom esperando para sair: não respeita fila, intervalo nem limite do dia, porque cupom acaba. */
export const nextCoupon = () => orderedQueue(queueMode()).find((o) => o.kind === 'cupom' && !o.scheduledAt && !isExpired(o) && openFor(o).length);

/** Posta a próxima da fila, ou a oferta `id` ("postar esta agora"). */
export async function postNext(opts = {}) {
  if (sending) return { ok: false, reason: 'Já tem um envio em andamento' };
  sending = true;
  try {
    return await sendNext(opts);
  } catch (err) {
    lastPost = Date.now(); // não tenta de novo a cada segundo
    throw err;
  } finally {
    sending = false;
    inFlight.clear();
  }
}

async function sendNext({ force = false, id = null }) {
  const p = config.posting;
  if (wa.status !== 'conectado') return { ok: false, reason: 'WhatsApp desconectado' };
  if (!p.groups.length) return { ok: false, reason: 'Nenhum grupo selecionado' };
  if (!force && postedToday() >= p.maxPerDay) return { ok: false, reason: 'Limite diário atingido' };

  const chosen = id ? getOffer(id) : null;
  const chosenExpired = !!chosen && isExpired(chosen);
  pruneQueue(); // nunca anuncia oferta vencida
  if (chosenExpired) return { ok: false, reason: 'Essa oferta venceu e saiu da fila' };
  let next = id ? getOffer(id) : pickNext();
  if (!next) return { ok: false, reason: id ? 'Essa oferta não está mais na fila' : 'Fila vazia' };
  if (!id && !openFor(next).length && p.groups.some((jid) => groupAccepts(jid, next.store))) {
    // a da vez só serve a grupos que estão fora do horário: passa para a próxima que tenha grupo aberto
    next = outgoingQueue().find((o) => openFor(o).length) || next;
  }
  const accepting = p.groups.filter((jid) => groupAccepts(jid, next.store));
  const targets = openFor(next);
  if (accepting.length && !targets.length) return { ok: false, reason: 'Fora do horário dos grupos que recebem essa loja' };
  if (!targets.length) {
    removeFromQueue(next.id);
    emit('offer.failed', `Nenhum grupo aceita ofertas de ${next.store}: "${String(next.title).slice(0, 60)}" saiu da fila`, offerSummary(next), 'warn');
    return { ok: false, reason: `Nenhum grupo ativo aceita ${next.store}` };
  }
  inFlight.add(next.id);
  // meli.la oficial (ou link padrão se o gerador falhar)
  const linked = await ensureMeliLink(next);
  // última conferência antes de sair: sem a sua identificação no link, não posta
  const problem = affiliateProblem(linked);
  if (problem) {
    blockQueued({ ...linked, affiliateUrls: problem.urls }, problem.reason);
    console.log(`[post] barrada: "${String(linked.title).slice(0, 50)}" (${problem.reason})`);
    notifyOwner('sem-comissao', `🚫 Segurei uma oferta porque o link não garante a sua comissão:\n\n${String(linked.title).slice(0, 80)}\n${problem.reason}\n\nEla está no painel → Fila → Barradas. Se chegarem outras nas próximas horas, elas também ficam lá.`);
    return { ok: false, blocked: true, reason: `${problem.reason}. Foi para Barradas` };
  }
  const offer = await ensurePhoto(linked);

  const text = formatOffer(offer);
  const { image, card } = await offerImage(offer, config.message.card);
  // "preview": imagem como prévia do link (não enche a galeria); "photo": manda como foto
  const preview = config.message.imageMode !== 'photo'
    // título curto e fixo: com título vazio o WhatsApp não desenha a prévia (sai sem foto),
    // e com o nome do produto a descrição aparece duas vezes
    ? await buildLinkPreview({ text, link: offer.link, title: 'Gabanna Promos', image })
    : null;
  const linkFor = trackOffer(offer, publicUrl()); // conta os cliques nos grupos escolhidos
  let sent = 0;
  const sentTo = [];
  const groupTexts = {}; // texto de cada grupo que tem mensagem própria (histórico de como saiu)
  for (const [i, jid] of targets.entries()) {
    try {
      const groupText = formatForGroup(offer, jid);
      if (groupText !== text) groupTexts[jid] = groupText;
      const link = groupText.includes(offer.link) ? linkFor(jid) : offer.link;
      // a prévia precisa ter o mesmo link do texto, senão o WhatsApp não a mostra
      if (link === offer.link) await sendOffer(jid, groupText, image, preview);
      else await sendOffer(jid, groupText.split(offer.link).join(link), image, preview && { ...preview, 'canonical-url': link, 'matched-text': link });
      sent++;
      sentTo.push(jid);
    } catch (err) {
      console.error(`[post] erro no grupo ${jid}:`, err.message);
    }
    if (i < targets.length - 1) {
      const [min, max] = p.delayBetweenGroupsSeconds;
      await sleep(rand(min, max) * 1000);
    }
  }
  // Instagram automático: guarda a imagem do post antes de apagar o card
  const igImage = sent && instagramAuto() ? await stageInstagramImage(image).catch(() => null) : null;
  deleteCard(card);
  lastPost = Date.now();
  draw = Math.random();
  // caiu no meio do envio e nada saiu: a oferta continua na fila (até vencer)
  if (!sent && wa.status !== 'conectado') return { ok: false, reason: 'WhatsApp desconectado' };
  const posted = markPosted(offer, sent > 0 ? 'ok' : 'erro', { sentTo, text, groupTexts: Object.keys(groupTexts).length ? groupTexts : undefined, sentAt: Date.now() });
  if (!sent) notifyOwner('post-erro', `❌ Não consegui postar "${offer.title.slice(0, 80)}" em nenhum dos ${targets.length} grupo(s). Veja os logs do robô.`, { everyMs: 3600e3 });
  else if (igImage) autoPublishInstagram(posted, igImage); // também vai para o Instagram (em segundo plano)
  if (sent && offer.kind === 'cupom') {
    noteSent(offer.store, [offer.coupon, ...(offer.coupons || [])].filter(Boolean));
    if (offer.clone) {
      const s = Math.max(1, Math.round((Date.now() - (offer.receivedAt || offer.createdAt)) / 1000));
      notifyOwner(`cupom:${offer.id}`, `🎟️ Chegou cupom e já postei em ${sent} grupo(s), ${s < 120 ? `${s} segundos` : `${Math.round(s / 60)} minutos`} depois:\n\n${offer.title}`);
    }
  }
  if (sent && !id && countsInSequence(next)) countPosted(next.store);
  schedulerState.lastPost = lastPost;
  console.log(`[post] "${offer.title.slice(0, 50)}" enviado para ${sent}/${targets.length} grupos`);
  return { ok: sent > 0, offer, sent };
}

async function tick() {
  if (busy) return;
  busy = true;
  schedulerState.lastTick = Date.now();
  try {
    pruneQueue();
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
      collectShopee().catch((err) => console.error('[shopee]', err.message));
    }
    const due = scheduledOffers().find((o) => o.scheduledAt <= Date.now());
    const coupon = nextCoupon();
    if (config.posting.paused) {
      schedulerState.lastReason = 'postagem automática pausada (painel ou controle pelo WhatsApp)';
    } else if (due && !sending && Date.now() - lastPost >= 20e3) {
      // hora marcada por você: sai mesmo fora do horário e do intervalo
      const r = await postNext({ force: true, id: due.id });
      schedulerState.lastReason = r.ok ? null : r.reason;
    } else if (!inWindow()) {
      schedulerState.lastReason = `fora do horário (${config.posting.startHour}h–${config.posting.endHour}h)`;
    } else if (coupon && wa.status === 'conectado' && !sending && Date.now() - lastPost >= COUPON_GAP_MS) {
      const r = await postNext({ force: true, id: coupon.id });
      schedulerState.lastReason = r.ok ? null : r.reason;
    } else if (!sending && Date.now() - lastPost >= intervalMs()) {
      // várias por vez (batchSize): saem em sequência e depois vale o intervalo
      const r = await postNext();
      const batch = config.posting.instant ? 1 : Number(config.posting.batchSize) || 1;
      for (let i = 1; r.ok && i < batch && !config.posting.paused; i++) {
        const [min, max] = config.posting.delayBetweenGroupsSeconds;
        await sleep(rand(min, max) * 1000);
        if (!(await postNext()).ok) break;
      }
      const reason = r.ok ? null : r.reason;
      // só registra quando o motivo muda (o loop roda a cada segundo)
      if (reason && reason !== schedulerState.lastReason && reason !== 'Fila vazia') console.log(`[post] não postou: ${reason}`);
      schedulerState.lastReason = reason;
      // em "receber e já enviar" a fila vazia é normal: só avisa depois de 3h sem nada
      const longIdle = !config.posting.instant || Date.now() - Math.max(lastPost, startedAt) > 3 * 3600e3;
      if (r.reason === 'Fila vazia' && wa.status === 'conectado' && longIdle) {
        notifyOwner('fila-vazia', '📭 A fila de ofertas está vazia: nada para postar agora. Confira se os grupos de origem estão mandando ofertas ou adicione uma pelo painel.');
      }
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
  // confere a cada segundo, para a oferta que chega sair na hora
  timers = [setInterval(tick, 1000)];
}

/** Para o loop e espera o post em andamento terminar (até 2 min). */
export async function stopScheduler() {
  timers.forEach(clearTimeout);
  for (let i = 0; (busy || sending) && i < 120; i++) await sleep(1000);
}
