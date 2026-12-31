// Controle pelo WhatsApp: um grupo seu vira controle remoto do robô.
// Mande um link → vira oferta na fila (com "agora" na mensagem, já posta).
// Comandos: pausar, ligar, status, fila, ajuda. Configuração em config.remote.
import { normalizeMessageContent } from 'baileys';
import { config, saveConfig } from './config.js';
import { sendText } from './whatsapp.js';
import { addManual } from './sources/manual.js';
import { postNext, outgoingQueue } from './scheduler.js';
import { formatOffer } from './format.js';
import { getQueue, postedToday } from './db.js';
import { cleanCode } from './coupons.js';

export const remoteState = { last: null, count: 0 };

const URL_RE = /https?:\/\/[^\s<>"']+/gi;
const cleanUrl = (u) => u.replace(/[*_~.,;:!?)\]]+$/, '');
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
const brl = (n) => Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const sentByMe = new Set(); // respostas do robô: não podem virar comando de novo
const handled = new Set(); // a mesma mensagem pode chegar como 'notify' e 'append'

export function remoteConfig() {
  return { enabled: false, group: '', ...(config.remote || {}) };
}

function getText(content) {
  return content?.conversation || content?.extendedTextMessage?.text || content?.imageMessage?.caption || content?.videoMessage?.caption || '';
}

async function reply(jid, text) {
  try {
    const m = await sendText(jid, `🤖 ${text}`);
    if (m?.key?.id) {
      sentByMe.add(m.key.id);
      if (sentByMe.size > 200) sentByMe.delete(sentByMe.values().next().value);
    }
  } catch (err) {
    console.error('[controle] não respondeu:', err.message);
  }
}

const HELP = [
  '*Controle do Gabanna Promos*',
  '',
  '🔗 Mande um *link* → entra na fila',
  '⚡ Link + *agora* → posta na hora',
  '🎟️ Link + *cupom CODIGO* → sai com esse cupom',
  '👀 *previa* + link → mostra o post sem publicar',
  '🔁 *converter* + link → devolve o seu link',
  '🕒 *agendar 18:30* + link → posta nessa hora',
  '⏸️ *pausar* → para a postagem automática',
  '▶️ *ligar* → volta a postar',
  '📊 *status* → como está o robô',
  '📋 *fila* → as próximas 5 ofertas',
].join('\n');

function statusText() {
  const p = config.posting;
  return [
    `*Status*`,
    `${p.paused ? '⏸️ Postagem pausada' : '▶️ Postando'} · das ${p.startHour}h às ${p.endHour}h`,
    `📤 Hoje: ${postedToday()}/${p.maxPerDay}`,
    `📋 Na fila: ${getQueue().length}`,
    `👥 Grupos: ${p.groups.length}`,
  ].join('\n');
}

function queueText() {
  const list = outgoingQueue().slice(0, 5);
  if (!list.length) return 'A fila está vazia.';
  return ['*Próximas ofertas*', ...list.map((o, i) => `${i + 1}. ${o.title.slice(0, 60)}${o.price ? ` · ${brl(o.price)}` : ''}`)].join('\n');
}

/** Retorna true se a mensagem era do grupo de controle (e não deve seguir para a cópia). */
export async function handleRemote(sock, msg) {
  const r = remoteConfig();
  const jid = msg.key.remoteJid;
  if (!r.enabled || !r.group || jid !== r.group) return false;
  const id = msg.key.id;
  if (sentByMe.has(id) || handled.has(id)) return true;
  // depois de uma queda chegam mensagens antigas: comando velho não é repetido
  const sentAt = Number(msg.messageTimestamp) * 1000;
  if (sentAt && Date.now() - sentAt > 3 * 60e3) return true;
  handled.add(id);
  if (handled.size > 300) handled.delete(handled.values().next().value);

  const text = getText(normalizeMessageContent(msg.message));
  if (!text || text.startsWith('🤖')) return true;
  const cmd = norm(text);
  remoteState.last = { text: text.slice(0, 80), at: Date.now() };
  remoteState.count++;

  const urls = [...new Set((text.match(URL_RE) || []).map(cleanUrl))].slice(0, 5);
  if (urls.length) {
    // em segundo plano: postar em vários grupos demora e não pode travar as outras mensagens
    addLinks(jid, text, cmd, urls).catch((err) => console.error('[controle]', err.message));
    return true;
  }

  if (/^(pausar|pausa|parar|desligar)$/.test(cmd)) {
    config.posting.paused = true;
    saveConfig();
    await reply(jid, '⏸️ Postagem automática *pausada*. Mande *ligar* para voltar.');
  } else if (/^(ligar|liga|voltar|continuar|retomar|iniciar)$/.test(cmd)) {
    config.posting.paused = false;
    saveConfig();
    await reply(jid, '▶️ Postagem automática *ligada*.');
  } else if (/^status\b/.test(cmd)) {
    await reply(jid, statusText());
  } else if (/^fila\b/.test(cmd)) {
    await reply(jid, queueText());
  } else if (/^(ajuda|comandos|menu|help|\?)/.test(cmd)) {
    await reply(jid, HELP);
  }
  return true; // conversa normal no grupo de controle: ignora
}

async function addLinks(jid, text, cmd, urls) {
    const now = /\bagora\b/.test(cmd);
    const preview = /^previa\b/.test(cmd);
    const convertOnly = /^converter\b/.test(cmd);
    let scheduledAt = null;
    if (/^agendar\b/.test(cmd)) {
      const at = cmd.match(/^agendar\s+([01]?\d|2[0-3])(?:[:h]([0-5]\d))?h?\s/);
      if (!at) return reply(jid, 'Para agendar: *agendar 18:30* e o link.');
      scheduledAt = new Date().setHours(Number(at[1]), Number(at[2] || 0), 0, 0);
      if (scheduledAt <= Date.now()) scheduledAt += 86400e3; // hora que já passou: amanhã
    }
    const coupon = cleanCode(text.match(/cupo[mn]\s*:?\s*\*?([A-Za-z0-9-]{3,30})/i)?.[1]) || null;
    const lines = [];
    for (const link of urls) {
      try {
        const res = await addManual({ link, coupon, scheduledAt }, { dryRun: preview || convertOnly });
        if (preview) {
          lines.push(formatOffer(res.offer) + (res.problem ? `\n\n⚠️ ${res.problem}. Assim ela iria para Barradas.` : ''));
          continue;
        }
        if (convertOnly) {
          // sem identificação de afiliado o link volta igual: avisa em vez de dizer que é seu
          lines.push(res.problem ? `⚠️ Não consegui converter esse link (${res.problem}):\n${link}` : res.offer.link);
          continue;
        }
        if (res.blocked) {
          lines.push(`🚫 Não entrou na fila. ${res.reason}.\nFicou em Barradas, no painel: de lá você pode postar mesmo assim.`);
          continue;
        }
        if (!res.ok) {
          lines.push(`⚠️ Já está na fila ou foi postado há pouco:\n${res.offer.title.slice(0, 80)}`);
          continue;
        }
        const o = res.offer;
        const info = `*${o.title.slice(0, 80)}*${o.price ? `\n${brl(o.price)}` : ''}${o.coupon ? ` · cupom ${o.coupon}` : ''}`;
        if (scheduledAt) {
          lines.push(`🕒 Agendada para ${new Date(scheduledAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}:\n${info}`);
        } else if (now) {
          const q = getQueue().find((x) => x.key === o.key);
          const sent = q ? await postNext({ force: true, id: q.id }) : { ok: false, reason: 'não achei na fila' };
          lines.push(sent.ok ? `✅ Postado em ${sent.sent} grupo(s):\n${info}` : `⚠️ Entrou na fila, mas não postou agora (${sent.reason}):\n${info}`);
        } else {
          const pos = outgoingQueue().findIndex((x) => x.key === o.key) + 1;
          lines.push(`✅ Na fila${pos ? ` (posição ${pos})` : ''}:\n${info}`);
        }
      } catch (err) {
        lines.push(`❌ Não consegui ler esse link: ${err.message}`);
      }
    }
    await reply(jid, lines.join('\n\n'));
}
