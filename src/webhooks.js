// Webhooks: a forma fácil de ligar a plataforma a outros sistemas (n8n, Make, Zapier,
// bots do Telegram, planilhas, seu próprio site...).
//
// ENTRADA: cada endpoint tem um token secreto na URL. O sistema de fora manda um POST com a
// oferta (link, título, preço...) ou com o texto de uma mensagem de promoção, e ela entra na
// fila (ou na aprovação) como qualquer outra.
//
// SAÍDA: a cada evento assinado (oferta postada, aprovada, WhatsApp caiu...) a plataforma
// manda um POST JSON para a URL cadastrada, assinado com HMAC-SHA256 no cabeçalho
// X-Gabanna-Signature (sha256=<hex>) usando o segredo do webhook.
import crypto from 'node:crypto';
import { kvGet, kvSet } from './store.js';
import { bus, EVENT_TYPES, emit } from './events.js';

const KEY = 'webhooks';
const hooks = { outgoing: [], incoming: [] };
const deliveries = []; // últimas entregas (para o painel)
const RETRIES = [5e3, 30e3, 120e3];

export async function initWebhooks() {
  Object.assign(hooks, { outgoing: [], incoming: [] }, (await kvGet(KEY)) || {});
  bus.on('event', (e) => {
    for (const h of hooks.outgoing) {
      if (h.enabled && (h.events.includes('*') || h.events.includes(e.type))) deliver(h, e);
    }
  });
}

const save = () => kvSet(KEY, hooks);
const token = (n = 24) => crypto.randomBytes(n).toString('base64url');

/** Lista para o painel. O segredo de saída aparece (você precisa dele para validar). */
export function webhooksView() {
  return {
    outgoing: hooks.outgoing.map((h) => ({ ...h, deliveries: deliveries.filter((d) => d.hookId === h.id).slice(0, 15) })),
    incoming: hooks.incoming,
    events: EVENT_TYPES,
  };
}

function validUrl(u) {
  try {
    const x = new URL(String(u || '').trim());
    return ['http:', 'https:'].includes(x.protocol) ? x.toString() : null;
  } catch {
    return null;
  }
}

function cleanEvents(list) {
  const ok = (Array.isArray(list) ? list : []).filter((e) => e === '*' || e in EVENT_TYPES);
  return ok.length ? [...new Set(ok)] : ['offer.posted'];
}

export function addOutgoing({ name, url, events }) {
  const u = validUrl(url);
  if (!u) throw new Error('URL inválida: use http:// ou https://');
  const h = { id: crypto.randomUUID(), name: String(name || '').trim().slice(0, 60) || new URL(u).hostname, url: u, events: cleanEvents(events), secret: `whsec_${token()}`, enabled: true, createdAt: Date.now(), lastStatus: null, lastAt: null, okCount: 0, failCount: 0 };
  hooks.outgoing.push(h);
  save();
  return h;
}

export function updateOutgoing(id, b) {
  const h = hooks.outgoing.find((x) => x.id === id);
  if (!h) throw new Error('Webhook não encontrado');
  if ('url' in b) {
    const u = validUrl(b.url);
    if (!u) throw new Error('URL inválida');
    h.url = u;
  }
  if ('name' in b) h.name = String(b.name || '').trim().slice(0, 60) || h.name;
  if ('events' in b) h.events = cleanEvents(b.events);
  if ('enabled' in b) h.enabled = !!b.enabled;
  if (b.rotateSecret) h.secret = `whsec_${token()}`;
  save();
  return h;
}

export function removeOutgoing(id) {
  hooks.outgoing = hooks.outgoing.filter((h) => h.id !== id);
  save();
}

export function sign(secret, body) {
  return `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
}

/** Entrega com novas tentativas (5 s, 30 s, 2 min). Retorna a primeira tentativa. */
async function deliver(h, e, attempt = 0) {
  const delivery = { id: crypto.randomUUID(), hookId: h.id, type: e.type, at: Date.now(), attempt: attempt + 1, status: null, ms: null, error: null };
  const body = JSON.stringify({ id: delivery.id, type: e.type, createdAt: new Date(e.at).toISOString(), message: e.message, data: e.data });
  const t0 = Date.now();
  try {
    const res = await fetch(h.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'GabannaPromos-Webhooks/1.0',
        'x-gabanna-event': e.type,
        'x-gabanna-delivery': delivery.id,
        'x-gabanna-signature': sign(h.secret, body),
      },
      body,
      signal: AbortSignal.timeout(10000),
    });
    delivery.status = res.status;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    h.okCount = (h.okCount || 0) + 1;
  } catch (err) {
    delivery.error = err.message;
    h.failCount = (h.failCount || 0) + 1;
    if (attempt < RETRIES.length && h.enabled) setTimeout(() => deliver(h, e, attempt + 1), RETRIES[attempt]);
  } finally {
    delivery.ms = Date.now() - t0;
    h.lastStatus = delivery.error ? `erro: ${delivery.error}` : delivery.status;
    h.lastAt = Date.now();
    deliveries.unshift(delivery);
    deliveries.length = Math.min(deliveries.length, 300);
    save();
  }
  return delivery;
}

/** Botão "Testar": manda um evento de exemplo e devolve o resultado na hora. */
export function testOutgoing(id) {
  const h = hooks.outgoing.find((x) => x.id === id);
  if (!h) throw new Error('Webhook não encontrado');
  return deliver(h, {
    type: 'webhook.test',
    at: Date.now(),
    message: 'Teste da Gabanna Promos: se você recebeu isto, o webhook está funcionando.',
    data: { title: 'Tênis esportivo (exemplo)', store: 'Mercado Livre', price: 126.75, oldPrice: 229.99, coupon: 'SEU10', link: 'https://exemplo.com/oferta' },
  }, RETRIES.length);
}

// ---- Entrada --------------------------------------------------------------------------------
/** approval: 'inherit' (segue a regra geral de aprovação) · 'skip' (entra direto na fila) · 'require' */
export function addIncoming({ name, approval }) {
  const h = { id: crypto.randomUUID(), name: String(name || '').trim().slice(0, 60) || 'Integração', token: `in_${token(18)}`, approval: ['inherit', 'skip', 'require'].includes(approval) ? approval : 'inherit', enabled: true, createdAt: Date.now(), count: 0, lastAt: null };
  hooks.incoming.push(h);
  save();
  return h;
}

export function updateIncoming(id, b) {
  const h = hooks.incoming.find((x) => x.id === id);
  if (!h) throw new Error('Endpoint não encontrado');
  if ('name' in b) h.name = String(b.name || '').trim().slice(0, 60) || h.name;
  if ('enabled' in b) h.enabled = !!b.enabled;
  if (['inherit', 'skip', 'require'].includes(b.approval)) h.approval = b.approval;
  if (b.rotateToken) h.token = `in_${token(18)}`;
  save();
  return h;
}

export function removeIncoming(id) {
  hooks.incoming = hooks.incoming.filter((h) => h.id !== id);
  save();
}

/** Acha o endpoint pelo token (comparação em tempo constante). */
export function incomingByToken(t) {
  const got = Buffer.from(String(t || ''));
  return hooks.incoming.find((h) => {
    const want = Buffer.from(h.token);
    return h.enabled && want.length === got.length && crypto.timingSafeEqual(want, got);
  });
}

export function countIncoming(h, n) {
  h.count = (h.count || 0) + n;
  h.lastAt = Date.now();
  save();
}

export { emit };
