// Avisos para o dono, fora do painel.
// Dois canais: a mensagem no WhatsApp (só funciona com o WhatsApp conectado) e um endereço de
// aviso (alerts.webhookUrl: Discord, Slack, Telegram, ntfy ou qualquer URL que receba JSON),
// que continua funcionando justamente quando o WhatsApp cai.
import { config } from './config.js';
import { bus } from './events.js';
import { wa } from './whatsapp.js';
import { ig } from './instagram.js';
import { storeInfo } from './store.js';
import { radarState } from './sources/radar.js';

const lastSent = new Map();
const DEFAULT_DOWN_MIN = 5;

/** Texto sem formatação do WhatsApp (*negrito*) para canais que não entendem. */
const plain = (t) => String(t).replace(/\*(.+?)\*/g, '$1').replace(/_(.+?)_/g, '$1');

export const alertsView = () => {
  const a = config.alerts || {};
  let host = '';
  try {
    host = a.webhookUrl ? new URL(a.webhookUrl).hostname : '';
  } catch {}
  return { enabled: a.enabled !== false, to: a.to || '', webhookHost: host, hasWebhook: !!a.webhookUrl, whatsappDownMinutes: Number(a.whatsappDownMinutes) || DEFAULT_DOWN_MIN };
};

/** Cabeçalhos e corpo conforme o serviço do endereço (ntfy quer texto puro; os outros, JSON). */
export function buildAlertRequest(url, text, { level = 'warn', title = 'Gabanna Promos' } = {}) {
  const body = plain(text);
  if (/(^|\.)ntfy\./i.test(new URL(url).hostname)) {
    return { headers: { title, priority: level === 'error' ? 'high' : 'default', 'content-type': 'text/plain; charset=utf-8' }, body };
  }
  // text = Slack e Telegram · content = Discord · message = serviços genéricos
  return { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: `${title}: ${body}`, content: `**${title}**\n${body}`, message: body, title, level, source: 'gabanna-promos' }) };
}

/** Manda para o endereço de aviso. Devolve { ok, status } ou { ok:false, error }. */
export async function pushAlert(text, { level = 'warn', title = 'Gabanna Promos' } = {}) {
  const url = config.alerts?.webhookUrl;
  if (!url) return { ok: false, error: 'Sem endereço de aviso configurado' };
  try {
    const res = await fetch(url, { method: 'POST', ...buildAlertRequest(url, text, { level, title }), signal: AbortSignal.timeout(8000) });
    if (!res.ok) return { ok: false, status: res.status, error: `O serviço respondeu HTTP ${res.status}` };
    return { ok: true, status: res.status };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** Aviso sem repetir: cada `key` só sai de novo depois de `everyMs`. Só pelo endereço de aviso. */
export async function alertOnce(key, text, { everyMs = 6 * 3600e3, level = 'warn' } = {}) {
  if (config.alerts?.enabled === false || !config.alerts?.webhookUrl) return;
  const last = lastSent.get(key);
  if (last && everyMs && Date.now() - last < everyMs) return;
  lastSent.set(key, Date.now());
  const r = await pushAlert(text, { level });
  if (!r.ok) console.error('[aviso] endereço de aviso falhou:', r.error);
}

// ---- Vigia ---------------------------------------------------------------------------
let downTimer = null;
let sweep = null;
let lastFailures = 0;

const downMs = () => (Number(config.alerts?.whatsappDownMinutes) || DEFAULT_DOWN_MIN) * 60e3;

function onEvent(e) {
  if (e.type === 'whatsapp.disconnected') {
    clearTimeout(downTimer);
    downTimer = setTimeout(() => {
      if (wa.status === 'conectado') return;
      const min = Math.round(downMs() / 60e3);
      alertOnce('wpp-caiu', `⚠️ O WhatsApp do robô está desconectado há mais de ${min} min. Nada está sendo postado nem copiado.\n\nAbra o painel → Dashboard: pode ser preciso ler o QR de novo.`, { level: 'error', everyMs: 2 * 3600e3 });
    }, downMs());
  } else if (e.type === 'whatsapp.connected') {
    clearTimeout(downTimer);
    if (lastSent.has('wpp-caiu')) {
      lastSent.delete('wpp-caiu');
      alertOnce('wpp-voltou', '✅ O WhatsApp do robô voltou a conectar.', { everyMs: 0, level: 'info' });
    }
  } else if (e.type === 'instagram.failed') {
    alertOnce('ig-falha', `❌ Falha ao publicar no Instagram: ${String(e.message).replace(/^Instagram:\s*/, '').slice(0, 200)}`, { everyMs: 3600e3, level: 'error' });
  }
}

function check() {
  // login do Instagram perto de vencer (a renovação automática falhou ou não aconteceu)
  const exp = ig.conn?.expiresAt;
  if (ig.conn?.token && exp) {
    const days = Math.floor((exp - Date.now()) / 86400e3);
    if (days <= 5) alertOnce('ig-token', days < 0 ? '❌ O login do Instagram venceu. Reconecte em Instagram → Conexão com a Meta.' : `⚠️ O login do Instagram vence em ${days} dia(s) e não renovou sozinho. Reconecte em Instagram → Conexão com a Meta.`, { everyMs: 24 * 3600e3, level: days < 0 ? 'error' : 'warn' });
  }
  // banco: gravações que falharam desde a última conferência
  if (storeInfo.failures > lastFailures) {
    alertOnce('banco', `❌ O banco de dados recusou ${storeInfo.failures - lastFailures} gravação(ões): ${storeInfo.lastError?.message || 'erro desconhecido'}. Confira o banco na hospedagem.`, { everyMs: 3600e3, level: 'error' });
  }
  lastFailures = storeInfo.failures;
  if (radarState.lastError) alertOnce('radar', `⚠️ O radar de ofertas não conseguiu buscar: ${radarState.lastError}`, { everyMs: 6 * 3600e3 });
}

export function initAlerts() {
  lastFailures = storeInfo.failures;
  bus.on('event', onEvent);
  sweep = setInterval(check, 10 * 60e3);
}

export function stopAlerts() {
  bus.off('event', onEvent);
  clearTimeout(downTimer);
  clearInterval(sweep);
}
