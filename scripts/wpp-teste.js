// Teste do WhatsApp com um número SECUNDÁRIO: npm run wpp-teste
//
// Usa o mesmo código do robô para conectar, listar grupos, enviar, receber e reconectar, mas numa
// pasta separada: não mexe na sessão, na fila nem no banco do robô. Só envia para o grupo que você
// escolher. Use depois de atualizar o Baileys (a biblioteca do WhatsApp), antes de publicar.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawn } from 'node:child_process';

// fora da pasta do projeto (e do OneDrive); as variáveis valem antes de carregar o código do robô
const DIR = process.env.WPP_TESTE_DIR || path.join(process.env.LOCALAPPDATA || os.homedir(), 'gabanna-wpp-teste');
process.env.STORAGE_DIR = DIR;
process.env.SECRETS_DIR = path.join(DIR, 'sem-segredos');
delete process.env.DATABASE_URL;
const PORT = Number(process.env.WPP_TESTE_PORT) || 3100;

const { initStore, closeStore, flush } = await import('../src/store.js');
const { wa, connectWhatsApp, reconnectWhatsApp, stopWhatsApp, listGroups, onMessage, buildLinkPreview, sendOffer, sendText } = await import('../src/whatsapp.js');
const { renderCard, deleteCard } = await import('../src/card.js');
const { ROOT } = await import('../src/paths.js');
const { downloadMediaMessage, normalizeMessageContent } = await import('baileys');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
async function step(name, fn) {
  try {
    const info = await fn();
    results.push([true, name]);
    console.log(`✅ ${name}${info ? `: ${info}` : ''}`);
  } catch (err) {
    results.push([false, name]);
    console.log(`❌ ${name}: ${err.message}`);
  }
}
async function until(fn, ms, what) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(300)) {
    const v = fn();
    if (v) return v;
  }
  throw new Error(`${what} (esperei ${ms / 1000} s)`);
}

// Página com o QR, só neste computador
const page = () => `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="3"><title>Teste do WhatsApp</title>
<body style="font-family:sans-serif;text-align:center;padding:40px"><h1>Teste com o número secundário</h1>
${wa.status === 'conectado' ? '<h2>✅ Conectado. Volte para o terminal.</h2>' : wa.qr ? `<p>WhatsApp do número <b>secundário</b> → Aparelhos conectados → Conectar aparelho</p><img width="360" src="${wa.qr}">` : '<p>Gerando o QR Code…</p>'}`;
const server = http.createServer((_req, res) => res.setHeader('content-type', 'text/html; charset=utf-8').end(page()));

async function main() {
  await initStore();
  await new Promise((ok, no) => server.once('error', no).listen(PORT, '127.0.0.1', ok));
  const url = `http://localhost:${PORT}`;
  console.log(`\n⚠️  Leia o QR com o número SECUNDÁRIO, nunca com o do robô.\nQR Code em ${url}\n`);
  if (process.platform === 'win32' && process.stdin.isTTY) spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore' });

  let waiting = null; // { jid, done } enquanto espera a foto
  onMessage(async (sock, msg) => {
    if (!waiting || msg.key.remoteJid !== waiting.jid || msg.key.fromMe) return;
    if (!normalizeMessageContent(msg.message)?.imageMessage) return;
    try {
      const buf = await downloadMediaMessage(msg, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage });
      waiting.done = { bytes: buf.length };
    } catch (err) {
      waiting.done = { error: err.message };
    }
  });

  await connectWhatsApp();
  await until(() => wa.status === 'conectado', 5 * 60e3, 'Ninguém leu o QR');
  console.log(`✅ Conectado como ${String(wa.me).split(':')[0].split('@')[0]}\n`);
  results.push([true, 'Conectar']);

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    await sleep(3000);
    let groups = [];
    await step('Listar os grupos', async () => {
      groups = await listGroups();
      if (!groups.length) throw new Error('esse número não está em nenhum grupo; crie um grupo de teste e rode de novo');
      return `${groups.length}`;
    });
    if (!groups.length) return;
    groups.forEach((g, i) => console.log(`  ${i + 1}. ${g.name} (${g.size} pessoas)`));
    const group = groups[Number(await rl.question('\nNúmero do grupo de TESTE (vai receber 3 mensagens; Enter cancela): ')) - 1];
    if (!group) return console.log('Nenhum grupo escolhido: nada foi enviado.');

    const link = 'https://www.mercadolivre.com.br';
    const text = `🧪 *Teste da Gabanna Promos*\n\nMensagem de teste, não é uma oferta.\n${link}`;
    const card = await renderCard({ id: 'teste', store: 'Mercado Livre', price: 279.9, oldPrice: 499.9, coupon: 'TESTE10', photo: path.join(ROOT, 'public', 'logo.png') });
    await step('Enviar texto', () => sendText(group.id, '🧪 Teste 1 de 3: texto simples').then(() => ''));
    await step('Enviar com imagem na prévia do link', async () => {
      const preview = await buildLinkPreview({ text, link, title: 'Gabanna Promos', image: card });
      if (!preview?.highQualityThumbnail) throw new Error('a prévia não foi montada');
      await sendOffer(group.id, text, null, preview);
    });
    await step('Enviar como foto', () => sendOffer(group.id, '🧪 Teste 3 de 3: foto com legenda', card).then(() => ''));
    deleteCard(card);
    const seen = await rl.question('\nAs 3 mensagens chegaram no grupo, com as 2 imagens aparecendo? (s/n): ');
    await step('Mensagens conferidas no celular', async () => {
      if (!/^s/i.test(seen.trim())) throw new Error('você respondeu que não');
    });

    console.log(`\n📷 Agora, de OUTRO número, mande uma foto no grupo "${group.name}". Espero até 2 minutos.`);
    waiting = { jid: group.id, done: null };
    await step('Receber e baixar uma foto', async () => {
      const r = await until(() => waiting.done, 120e3, 'A foto não chegou');
      if (r.error || !r.bytes) throw new Error(r.error || 'arquivo vazio');
      return `${Math.round(r.bytes / 1024)} KB`;
    });

    await step('Reconectar sem ler o QR de novo', async () => {
      await reconnectWhatsApp();
      await until(() => {
        if (wa.qr) throw new Error('pediu o QR de novo');
        return wa.status === 'conectado';
      }, 60e3, 'Não voltou a conectar');
      await sendText(group.id, '🧪 Reconectado: teste terminado');
    });
  } finally {
    rl.close();
  }
}

try {
  await main();
} catch (err) {
  results.push([false, err.message]);
  console.error(`\n❌ ${err.message}`);
}
const bad = results.filter(([ok]) => !ok);
console.log(`\n${bad.length ? `Falhou: ${bad.map(([, n]) => n).join('; ')}` : 'Nenhuma falha.'} (${results.length - bad.length} de ${results.length} etapas certas)`);
console.log(`A sessão de teste fica em ${DIR}. Ao terminar, remova o aparelho no WhatsApp do número secundário e apague essa pasta.`);
stopWhatsApp();
server.close();
server.closeAllConnections();
await flush();
await closeStore();
process.exit(bad.length ? 1 : 0);
