// Eventos da plataforma: alimentam a atividade ao vivo do painel e os webhooks de saída.
import { EventEmitter } from 'node:events';
import { saveEvent } from './store.js';

export const bus = new EventEmitter();
bus.setMaxListeners(200);

/** Tipos de evento que os webhooks podem assinar (e o texto que aparece no painel). */
export const EVENT_TYPES = {
  'offer.pending': 'Oferta esperando aprovação',
  'offer.queued': 'Oferta entrou na fila',
  'offer.approved': 'Oferta aprovada',
  'offer.rejected': 'Oferta reprovada',
  'offer.blocked': 'Oferta barrada pelos filtros',
  'offer.posted': 'Oferta postada no WhatsApp',
  'offer.failed': 'Falha ao postar',
  'offer.expired': 'Oferta venceu na fila',
  'instagram.posted': 'Post publicado no Instagram',
  'instagram.failed': 'Falha ao publicar no Instagram',
  'instagram.skipped': 'Post do Instagram adiado pelo limite do dia',
  'whatsapp.connected': 'WhatsApp conectado',
  'whatsapp.disconnected': 'WhatsApp desconectado',
  'connection.changed': 'Conexão com loja alterada',
  'radar.run': 'Radar de ofertas buscou novidades',
  'backup.restore': 'Backup restaurado',
  'audit.change': 'Alteração feita no painel',
  'audit.login': 'Entrada e saída do painel',
};

/** Resumo público de uma oferta (vai no webhook e no feed: nunca leva dados internos). */
export function offerSummary(o) {
  if (!o) return null;
  return {
    id: o.id,
    title: o.title,
    store: o.store,
    price: o.price ?? null,
    oldPrice: o.oldPrice ?? null,
    discount: o.discount ?? o.discountPct ?? null,
    coupon: o.coupon || null,
    link: o.link,
    imageUrl: o.imageUrl || null,
    origin: o.radar ? 'radar' : o.webhook ? 'webhook' : o.clone ? 'grupo' : o.manual ? 'painel' : 'busca',
    createdAt: o.createdAt || null,
    postedAt: o.postedAt || null,
  };
}

const recent = [];

/** Registra um evento: grava no banco, avisa o painel ao vivo e dispara os webhooks. */
export function emit(type, message, data = null, level = 'info') {
  const e = { at: Date.now(), type, level, message, data };
  recent.unshift(e);
  recent.length = Math.min(recent.length, 200);
  saveEvent(e);
  bus.emit('event', e);
  return e;
}

export const recentEvents = () => recent;
