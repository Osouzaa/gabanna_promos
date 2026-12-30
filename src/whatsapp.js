// Conexão com o WhatsApp via Baileys (não oficial). Conecta lendo um QR Code no painel.
// Use um número dedicado ao robô: envio em massa pode levar a bloqueio.
import makeWASocket, { DisconnectReason, fetchLatestWaWebVersion, fetchLatestBaileysVersion, Browsers, prepareWAMessageMedia } from 'baileys';
import fs from 'node:fs';
import sharp from 'sharp';
import QRCode from 'qrcode';
import pino from 'pino';
import { useDbAuthState, wipeDbAuth } from './waauth.js';
import { emit } from './events.js';
import { config } from './config.js';
import { pushAlert } from './alerts.js';

export const wa = { sock: null, status: 'desconectado', qr: null, me: null, lastDisconnect: null, nextRetryAt: null };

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
  const viaWhatsApp = wa.status === 'conectado' && !!jid;
  if (!viaWhatsApp && !config.alerts?.webhookUrl) return;
  lastAlert.set(key, Date.now());
  // o endereço de aviso (Discord, Telegram...) recebe junto, para o aviso chegar mesmo se o WhatsApp falhar
  if (config.alerts?.webhookUrl) pushAlert(text).then((r) => !r.ok && console.error('[aviso] endereço de aviso falhou:', r.error));
  if (!viaWhatsApp) return;
  try {
    await send(jid, { text: `🤖 *Gabanna Promos*\n\n${text}` });
    console.log(`[aviso] ${key}`);
  } catch (err) {
    console.error('[aviso] não enviou:', err.message);
  }
}
/** Função chamada a cada mensagem nova recebida: (sock, msg) => Promise */
export function onMessage(fn) {
  messageHandler = fn;
}

// ---- Conexão -----------------------------------------------------------------------------
// Cada tentativa tem um número (`generation`): eventos de sockets antigos são ignorados, para
// nunca existirem dois robôs na mesma sessão (um derruba o outro).
let generation = 0;
let retryTimer = null;
let resetting = null;
let versionCache = null;
const fails = { network: 0, replaced: 0 };
const clearFails = () => Object.assign(fails, { network: 0, replaced: 0 });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (promise, ms) => Promise.race([promise, sleep(ms)]);
/** Como `within`, mas dá erro se passar do tempo (para o envio nunca ficar preso para sempre). */
function withTimeout(promise, ms, what) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${what}: sem resposta em ${ms / 1000}s`)), ms); }),
  ]).finally(() => clearTimeout(t));
}
const send = (jid, content) => withTimeout(wa.sock.sendMessage(jid, content), 60e3, 'envio');
const backoff = (n) => Math.min(5000 * 2 ** (n - 1), 120e3);

/**
 * Versão do WhatsApp Web que o robô informa. Versão velha é recusada (erro 405) e o QR não
 * aparece. Ordem: variável WA_VERSION (ex.: "2.3000.123") → o próprio WhatsApp Web → a mais
 * nova entre a lista do Baileys (que atrasa) e KNOWN_VERSION.
 */
const KNOWN_VERSION = [2, 3000, 1060042243]; // a que vem com o Baileys 7.3.1 (25/12/2026)
let versionInfo = ''; // versão e origem da última tentativa (log e painel)

async function waVersion() {
  const use = (version, source) => {
    const info = `${version.join('.')} (${source})`;
    if (info !== versionInfo) console.log(`[wpp] versão do WhatsApp: ${info}`);
    versionInfo = info;
    return version;
  };
  const forced = String(process.env.WA_VERSION || '').trim();
  if (/^\d+\.\d+\.\d+$/.test(forced)) return use(forced.split('.').map(Number), 'variável WA_VERSION');
  if (versionCache && Date.now() - versionCache.at < 3600e3) return use(versionCache.version, 'WhatsApp Web');

  const web = await within(fetchLatestWaWebVersion(), 10e3);
  if (web?.isLatest) {
    versionCache = { version: web.version, at: Date.now() };
    return use(web.version, 'WhatsApp Web');
  }
  console.log(`[wpp] não consegui a versão no WhatsApp Web: ${web?.error?.message || 'sem resposta'}`);
  const lib = await within(fetchLatestBaileysVersion(), 10e3);
  if (lib?.isLatest && lib.version[2] > KNOWN_VERSION[2]) return use(lib.version, 'lista do Baileys');
  return use(KNOWN_VERSION, 'reserva do robô');
}

/** Fecha o socket atual sem apagar a sessão. A promessa termina quando ele fechou (nunca dá erro). */
async function endSocket() {
  try {
    await wa.sock?.end(undefined);
  } catch {}
}

/** Invalida a tentativa atual: cancela a reconexão agendada e fecha o socket. */
function abandon() {
  generation++;
  clearTimeout(retryTimer);
  wa.nextRetryAt = null;
  wa.qr = null;
  return endSocket();
}

function retryIn(ms) {
  clearTimeout(retryTimer);
  wa.nextRetryAt = Date.now() + ms;
  retryTimer = setTimeout(connectWhatsApp, ms);
}

async function wipeSession() {
  try {
    await wipeDbAuth();
  } catch (err) {
    console.error('[wpp] não apagou a sessão antiga:', err.message);
  }
  wa.me = null;
}

/** Decide o que fazer quando a conexão fecha. `paired` = já existe um aparelho conectado salvo. */
export function handleClose(code, paired) {
  const note = (reason) => {
    wa.lastDisconnect = { code: code ?? null, reason, at: Date.now() };
    console.log(`[wpp] ${reason} (código ${code ?? '?'})`);
  };
  // logo depois de ler o QR o WhatsApp sempre pede para reabrir a conexão
  if (code === DisconnectReason.restartRequired) return retryIn(1000);
  if (code === DisconnectReason.loggedOut || code === DisconnectReason.multideviceMismatch) {
    note('O aparelho foi desconectado. Gerando um QR Code novo');
    return wipeSession().then(() => retryIn(2000));
  }
  if (code === DisconnectReason.forbidden) {
    return note('O WhatsApp recusou este número (possível bloqueio). Confira no celular antes de tentar de novo');
  }
  if (code === DisconnectReason.connectionReplaced) {
    // nunca desiste de vez (senão o robô fica o dia todo sem postar): depois de 3 vezes, tenta a cada 30 min
    if (++fails.replaced > 3) {
      note('A sessão está aberta em outro lugar. Feche o outro robô (ex.: o do PC). Nova tentativa em 30 min, ou clique em Reconectar');
      return retryIn(30 * 60e3);
    }
    note('Outro robô abriu esta mesma sessão. Nova tentativa em 10 min');
    return retryIn(600e3);
  }
  if (code === 405) {
    versionCache = null; // busca a versão de novo na próxima tentativa
    note(`O WhatsApp recusou a conexão (erro 405) com a versão ${versionInfo}. Tentando de novo`);
    return retryIn(backoff(++fails.network));
  }
  // ainda sem login: o QR venceu ou a conexão caiu; gera outro em seguida
  if (!paired) {
    note(`Ainda sem QR Code lido (código ${code ?? '?'}). Gerando outro`);
    return retryIn(3000);
  }
  // código 500 (badSession) é falha do servidor do WhatsApp, não da sessão salva: também tenta de novo
  note(code === DisconnectReason.badSession ? 'O servidor do WhatsApp falhou. Reconectando' : 'A conexão caiu. Reconectando');
  return retryIn(backoff(++fails.network));
}

/** Abre a conexão. Nunca lança erro: se falhar, agenda outra tentativa. */
export async function connectWhatsApp() {
  const closing = abandon();
  const mine = generation;
  wa.status = 'conectando';
  try {
    await within(closing, 5000); // dois sockets na mesma sessão se derrubam: espera o antigo fechar
    const { state, saveCreds } = await useDbAuthState();
    const version = await waVersion();
    if (mine !== generation) return; // outra tentativa começou enquanto esta preparava

    const sock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: 'silent' }),
      browser: Browsers.windows('Gabanna PROMO'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });
    wa.sock = sock;

    sock.ev.on('creds.update', async () => {
      if (mine !== generation) return; // não regrava uma sessão que acabou de ser apagada
      try {
        await saveCreds();
      } catch (err) {
        console.error('[wpp] não salvou a sessão:', err.message);
      }
    });
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      // 'append' também chega: mensagens que você manda do celular do robô (controle remoto)
      if (mine !== generation || !['notify', 'append'].includes(type) || !messageHandler) return;
      for (const msg of messages) {
        try {
          await messageHandler(sock, msg, type);
        } catch (err) {
          console.error('[wpp] erro processando mensagem:', err.message);
        }
      }
    });
    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
      if (mine !== generation) return;
      if (qr) {
        const dataUrl = await QRCode.toDataURL(qr);
        if (mine !== generation || wa.status === 'desconectado') return;
        wa.qr = dataUrl;
        wa.status = 'aguardando QR';
        console.log('[wpp] Abra o painel → Configurações e leia o QR Code com o WhatsApp do robô.');
      }
      if (connection === 'open') {
        wa.status = 'conectado';
        wa.qr = null;
        wa.me = sock.user?.id;
        wa.lastDisconnect = null;
        wa.nextRetryAt = null;
        clearFails();
        console.log('[wpp] conectado como', wa.me);
        emit('whatsapp.connected', `WhatsApp conectado (${String(wa.me).split(':')[0].split('@')[0]})`, { me: wa.me });
        const offMin = disconnectedAt ? Math.round((Date.now() - disconnectedAt) / 60000) : 0;
        disconnectedAt = null;
        if (offMin >= 5) notifyOwner('wpp-volta', `✅ WhatsApp do robô voltou depois de ${offMin} min desconectado. Nesse tempo nada foi postado nem copiado.`, { everyMs: 0 });
      }
      if (connection === 'close') {
        const wasOpen = wa.status === 'conectado';
        wa.status = 'desconectado';
        wa.qr = null;
        disconnectedAt ??= Date.now();
        if (wasOpen) emit('whatsapp.disconnected', 'WhatsApp desconectado', { code: lastDisconnect?.error?.output?.statusCode ?? null }, 'warn');
        handleClose(lastDisconnect?.error?.output?.statusCode, !!state.creds.me);
      }
    });
  } catch (err) {
    if (mine !== generation) return;
    wa.status = 'desconectado';
    wa.lastDisconnect = { code: null, reason: `Não consegui conectar: ${err.message}`, at: Date.now() };
    console.error('[wpp] erro ao conectar:', err.message);
    retryIn(backoff(++fails.network));
  }
}

/** Botão "Reconectar": tenta de novo agora, mantendo a sessão salva. */
export function reconnectWhatsApp() {
  if (resetting) return resetting;
  clearFails();
  wa.lastDisconnect = null;
  return connectWhatsApp();
}

/** Botão "Desconectar e gerar QR novo": sai do aparelho, apaga a sessão e abre um QR. */
export function resetWhatsApp() {
  resetting ??= (async () => {
    const wasOpen = wa.status === 'conectado';
    const old = wa.sock;
    generation++; // a partir daqui os eventos do socket antigo não valem
    clearTimeout(retryTimer);
    Object.assign(wa, { status: 'conectando', qr: null, nextRetryAt: null, lastDisconnect: null });
    try {
      if (wasOpen) await within(old.logout(), 5000);
    } catch (err) {
      console.error('[wpp] não avisou o WhatsApp da saída:', err.message);
    } finally {
      endSocket();
    }
    await sleep(500); // deixa terminar gravações pendentes da sessão antiga
    await wipeSession();
    disconnectedAt = null;
    clearFails();
    await connectWhatsApp();
  })().finally(() => {
    resetting = null;
  });
  return resetting;
}

/** Desligamento do robô: fecha sem reconectar e sem apagar a sessão. */
export function stopWhatsApp() {
  abandon();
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
    const jpeg = await sharp(buf).resize(1080, 1080, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }).jpeg({ quality: 92 }).toBuffer();
    const { imageMessage } = await withTimeout(prepareWAMessageMedia(
      { image: jpeg },
      { upload: wa.sock.waUploadToServer, mediaTypeOverride: 'thumbnail-link' },
    ), 60e3, 'upload da prévia');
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

/** Mensagem de texto simples (respostas do controle remoto). Retorna a mensagem enviada. */
export function sendText(jid, text) {
  if (wa.status !== 'conectado' || !wa.sock) throw new Error('WhatsApp desconectado');
  return send(jid, { text });
}

export async function sendOffer(jid, text, image, linkPreview = null) {
  if (linkPreview) {
    try {
      return await send(jid, { text, linkPreview });
    } catch (err) {
      console.error('[wpp] falhou enviar com prévia do link, tentando como foto:', err.message);
    }
  }
  if (image) {
    try {
      return await send(jid, { image: { url: image }, caption: text });
    } catch (err) {
      console.error('[wpp] falhou enviar imagem, mandando só texto:', err.message);
    }
  }
  return send(jid, { text });
}
