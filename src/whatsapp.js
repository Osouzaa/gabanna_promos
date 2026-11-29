// Conexão com o WhatsApp via Baileys (não oficial). Conecta lendo um QR Code no painel.
// Use um número dedicado ao robô: envio em massa pode levar a bloqueio.
import makeWASocket, { DisconnectReason, useMultiFileAuthState, fetchLatestBaileysVersion, Browsers, prepareWAMessageMedia } from 'baileys';
import fs from 'node:fs';
import sharp from 'sharp';
import QRCode from 'qrcode';
import pino from 'pino';
import { AUTH_DIR } from './paths.js';
import { config } from './config.js';

export const wa = { sock: null, status: 'desconectado', qr: null, me: null };

let messageHandler = null;
let disconnectedAt = null;

// ---- Avisos para o dono ---------------------------------------------------------------
// Manda uma mensagem para alerts.to (ou para o próprio número do robô, "Mensagem para você")
// quando algo precisa de atenção. Cada tipo de aviso repete no máximo a cada `everyMs`.
const lastAlert = new Map();
function ownerJid() {
  const to = String(config.alerts?.to || '').replace(/\D/g, '');
  if (to) return `${to.startsWith('55') || to.length > 11 ? to : `55${to}`}@s.whatsapp.net`;
  const me = wa.sock?.user?.id;
  return me ? `${me.split(':')[0].split('@')[0]}@s.whatsapp.net` : null;
}

export async function notifyOwner(key, text, { everyMs = 6 * 3600e3 } = {}) {
  if (config.alerts?.enabled === false) return;
  const last = lastAlert.get(key);
  if (last && everyMs && Date.now() - last < everyMs) return;
  const jid = ownerJid();
  if (wa.status !== 'conectado' || !jid) return;
  lastAlert.set(key, Date.now());
  try {
    await wa.sock.sendMessage(jid, { text: `🤖 *Gabanna Promos*\n\n${text}` });
    console.log(`[aviso] ${key}`);
  } catch (err) {
    console.error('[aviso] não enviou:', err.message);
  }
}
/** Função chamada a cada mensagem nova recebida: (sock, msg) => Promise */
export function onMessage(fn) {
  messageHandler = fn;
}

export async function connectWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    browser: Browsers.windows('Gabanna PROMO'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });
  wa.sock = sock;
  wa.status = 'conectando';

  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify' || !messageHandler) return;
    for (const msg of messages) {
      try {
        await messageHandler(sock, msg);
      } catch (err) {
        console.error('[wpp] erro processando mensagem:', err.message);
      }
    }
  });
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      wa.qr = await QRCode.toDataURL(qr);
      wa.status = 'aguardando QR';
      console.log('[wpp] Abra o painel e leia o QR Code com o WhatsApp do robô.');
    }
    if (connection === 'open') {
      wa.status = 'conectado';
      wa.qr = null;
      wa.me = sock.user?.id;
      console.log('[wpp] conectado como', wa.me);
      const offMin = disconnectedAt ? Math.round((Date.now() - disconnectedAt) / 60000) : 0;
      disconnectedAt = null;
      if (offMin >= 5) notifyOwner('wpp-volta', `✅ WhatsApp do robô voltou depois de ${offMin} min desconectado. Nesse tempo nada foi postado nem copiado.`, { everyMs: 0 });
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      wa.status = 'desconectado';
      disconnectedAt ??= Date.now();
      if (code === DisconnectReason.loggedOut) {
        console.log('[wpp] Sessão encerrada. Limpando login antigo e gerando QR Code novo...');
        fs.rmSync(AUTH_DIR, { recursive: true, force: true });
        setTimeout(connectWhatsApp, 2000);
        return;
      }
      if (code === DisconnectReason.connectionReplaced) {
        console.log('[wpp] Outro robô abriu com essa mesma sessão. Feche as outras janelas do robô e reinicie este.');
        return;
      }
      console.log('[wpp] conexão caiu, reconectando em 5s...');
      setTimeout(connectWhatsApp, 5000);
    }
  });
}

export async function listGroups() {
  if (wa.status !== 'conectado') return [];
  const groups = await wa.sock.groupFetchAllParticipating();
  return Object.values(groups)
    .map((g) => ({ id: g.id, name: g.subject, size: g.participants?.length || 0 }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Monta a prévia do link com a imagem da oferta (card ou foto do produto).
 * A imagem aparece grande em cima da mensagem, mas como prévia: não vai para a galeria de quem recebe.
 * Retorna null se não der (aí o post vai como foto ou texto).
 */
export async function buildLinkPreview({ text, link, title, image }) {
  if (!image) return null;
  const matched = link && text.includes(link) ? link : text.match(/https?:\/\/\S+/)?.[0];
  if (!matched) return null;
  try {
    let buf;
    if (/^https?:\/\//.test(image)) {
      const res = await fetch(image, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      buf = Buffer.from(await res.arrayBuffer());
    } else {
      buf = fs.readFileSync(image);
    }
    // WhatsApp espera JPEG; webp/png da loja são convertidos
    const jpeg = await sharp(buf).resize(1080, 1080, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }).jpeg({ quality: 85 }).toBuffer();
    const { imageMessage } = await prepareWAMessageMedia(
      { image: jpeg },
      { upload: wa.sock.waUploadToServer, mediaTypeOverride: 'thumbnail-link' },
    );
    return {
      'canonical-url': matched,
      'matched-text': matched,
      title: (title || '').slice(0, 120),
      description: '',
      jpegThumbnail: imageMessage?.jpegThumbnail ? Buffer.from(imageMessage.jpegThumbnail) : undefined,
      highQualityThumbnail: imageMessage || undefined,
    };
  } catch (err) {
    console.error('[wpp] não montou a prévia do link:', err.message);
    return null;
  }
}

export async function sendOffer(jid, text, image, linkPreview = null) {
  if (linkPreview) {
    try {
      return await wa.sock.sendMessage(jid, { text, linkPreview });
    } catch (err) {
      console.error('[wpp] falhou enviar com prévia do link, tentando como foto:', err.message);
    }
  }
  if (image) {
    try {
      return await wa.sock.sendMessage(jid, { image: { url: image }, caption: text });
    } catch (err) {
      console.error('[wpp] falhou enviar imagem, mandando só texto:', err.message);
    }
  }
  return wa.sock.sendMessage(jid, { text });
}
