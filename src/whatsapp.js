// Conexão com o WhatsApp via Baileys (não oficial). Conecta lendo um QR Code no painel.
// Use um número dedicado ao robô: envio em massa pode levar a bloqueio.
import makeWASocket, { DisconnectReason, useMultiFileAuthState, fetchLatestBaileysVersion, Browsers } from 'baileys';
import fs from 'node:fs';
import QRCode from 'qrcode';
import pino from 'pino';
import { AUTH_DIR } from './paths.js';

export const wa = { sock: null, status: 'desconectado', qr: null, me: null };

let messageHandler = null;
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
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      wa.status = 'desconectado';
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

export async function sendOffer(jid, text, image) {
  if (image) {
    try {
      return await wa.sock.sendMessage(jid, { image: { url: image }, caption: text });
    } catch (err) {
      console.error('[wpp] falhou enviar imagem, mandando só texto:', err.message);
    }
  }
  return wa.sock.sendMessage(jid, { text });
}
