import { config, loadConfig } from './config.js';
import { initStore, closeStore, pruneOffers, storeInfo } from './store.js';
import { connectWhatsApp, stopWhatsApp, onMessage, wa } from './whatsapp.js';
import { startScheduler, stopScheduler } from './scheduler.js';
import { startServer } from './server.js';
import { handleMessage, MEDIA_DIR } from './clone.js';
import { handleRemote } from './remote.js';
import { learnMyParams } from './sources/mercadolivre.js';
import { initGerador } from './sources/mlgerador.js';
import { cleanOrphanMedia, initDb, getQueue, getBlocked, getCoupons } from './db.js';
import { initAffiliate } from './affiliate.js';
import { initAuth, firstAdminInvite } from './auth.js';
import { initConnections, refreshMlToken } from './connections.js';
import { initInstagram, refreshInstagramToken, publicUrl } from './instagram.js';
import { initWebhooks } from './webhooks.js';
import { initClicks, pruneClicks } from './clicks.js';
import { initSequence } from './sequence.js';
import { initRadar, stopRadar } from './sources/radar.js';
import { initAlerts, stopAlerts } from './alerts.js';
import { initCouponFeed, stopCouponFeed } from './sources/coupon-feed.js';
import { startHeartbeat, stopHeartbeat } from './heartbeat.js';
import { startKeepAlive, stopKeepAlive } from './keepalive.js';

process.on('unhandledRejection', (err) => console.error('[erro]', err));

// 1. banco de dados e tudo o que mora nele
await initStore();
await loadConfig();
console.log(`[robo] iniciando (fuso ${config.timezone}, agora ${new Date().toLocaleString('pt-BR')}, banco ${storeInfo.kind})`);
await initDb();
await Promise.all([initAuth(), initGerador(), initConnections(), initInstagram(), initWebhooks(), initClicks(), initSequence()]);
await initAffiliate({ offers: [...getQueue(), ...getBlocked()], coupons: getCoupons() });
await initRadar();
initAlerts();
await initCouponFeed();
await cleanOrphanMedia(MEDIA_DIR);

// 2. painel e robô
const server = await startServer();
try {
  const token = firstAdminInvite(process.env.ADMIN_INVITE);
  if (token) console.log(`[painel] crie a senha do administrador (link de uso único): ${publicUrl()}/login?convite=${token}`);
} catch (err) {
  console.error('[painel] ADMIN_INVITE:', err.message);
}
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

// 3. manutenção: renova logins das lojas e limpa o banco
const jobs = [
  setInterval(() => {
    refreshMlToken();
    refreshInstagramToken();
  }, 15 * 60e3),
  setInterval(pruneClicks, 6 * 3600e3),
  setInterval(() => cleanOrphanMedia(MEDIA_DIR).catch((err) => console.error('[foto] faxina:', err.message)), 3600e3),
  setInterval(() => pruneOffers().catch((err) => console.error('[banco] limpeza:', err.message)), 12 * 3600e3),
];
refreshMlToken();
refreshInstagramToken();

// Ctrl+C, pm2 restart, docker stop, deploy novo: termina o post em andamento e grava tudo antes de sair.
let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`[robo] ${signal} recebido, desligando...`);
  const force = setTimeout(() => process.exit(1), 150e3);
  jobs.forEach(clearInterval);
  stopHeartbeat();
  stopKeepAlive();
  stopRadar();
  stopAlerts();
  stopCouponFeed();
  await stopScheduler();
  stopWhatsApp();
  await closeStore();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  clearTimeout(force);
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
