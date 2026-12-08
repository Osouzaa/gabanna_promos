import { config } from './config.js';
import { connectWhatsApp, stopWhatsApp, onMessage, wa } from './whatsapp.js';
import { startScheduler, stopScheduler } from './scheduler.js';
import { startServer } from './server.js';
import { handleMessage, MEDIA_DIR } from './clone.js';
import { handleRemote } from './remote.js';
import { learnMyParams } from './sources/mercadolivre.js';
import { cleanOrphanMedia, save, getQueue } from './db.js';
import { startHeartbeat, stopHeartbeat } from './heartbeat.js';
import { startKeepAlive, stopKeepAlive } from './keepalive.js';

process.on('unhandledRejection', (err) => console.error('[erro]', err));

console.log(`[robo] iniciando (fuso ${config.timezone}, agora ${new Date().toLocaleString('pt-BR')})`);
cleanOrphanMedia(MEDIA_DIR);
const server = await startServer();
await learnMyParams();
// grupo de controle primeiro (comandos e links seus); o resto segue para a cópia de ofertas
onMessage(async (sock, msg, type) => {
  if (await handleRemote(sock, msg)) return;
  await handleMessage(sock, msg, type);
});
await connectWhatsApp();
startScheduler();
startHeartbeat(() => `WhatsApp ${wa.status} · ${getQueue().length} na fila`);
startKeepAlive();

// Ctrl+C, pm2 restart, docker stop: termina o post em andamento e grava tudo antes de sair.
let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`[robo] ${signal} recebido, desligando...`);
  const force = setTimeout(() => process.exit(1), 150e3);
  stopHeartbeat();
  stopKeepAlive();
  await stopScheduler();
  save();
  stopWhatsApp();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  clearTimeout(force);
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
