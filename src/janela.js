// Horário ligado: roda o robô só dentro de HORARIO_LIGADO (ex.: "07:55-22:00", no fuso do TZ).
// No Railway, o cron do serviço liga o container no começo do horário; este guarda:
//   - religa o robô se ele cair ou for reiniciado pelo painel (antes era o restart "Always");
//   - na hora do fim, pede para o robô desligar com calma (SIGTERM) e sai com código 0,
//     para o container parar e não gastar até o próximo cron.
// Sem HORARIO_LIGADO, só roda o robô, como antes.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROBO = fileURLToPath(new URL('./index.js', import.meta.url));
const ARGS = ['--max-old-space-size=320', ROBO];

function parseWindow(text) {
  const m = String(text || '').trim().match(/^(\d{1,2}):?(\d{2})?\s*-\s*(\d{1,2}):?(\d{2})?$/);
  if (!m) return null;
  const start = Number(m[1]) * 60 + Number(m[2] || 0);
  const end = Number(m[3]) * 60 + Number(m[4] || 0);
  if (start >= end || end > 24 * 60) return null;
  return { start, end };
}

const at = (minutes, base = new Date()) => {
  const d = new Date(base);
  d.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  return d;
};

const janela = parseWindow(process.env.HORARIO_LIGADO);
if (process.env.HORARIO_LIGADO && !janela) console.error(`[horario] HORARIO_LIGADO inválido: "${process.env.HORARIO_LIGADO}". Rodando sem horário.`);

let child = null;
let stopping = false;
let restarts = [];

function start() {
  child = spawn(process.execPath, ARGS, { stdio: 'inherit', env: process.env });
  child.on('exit', (code, signal) => {
    child = null;
    if (stopping || !janela) process.exit(stopping ? 0 : code ?? (signal ? 1 : 0));
    // caiu ou foi reiniciado pelo painel dentro do horário: sobe de novo
    restarts = restarts.filter((t) => Date.now() - t < 10 * 60e3);
    restarts.push(Date.now());
    if (restarts.length > 10) {
      console.error('[horario] o robô caiu 10 vezes em 10 minutos. Saindo com erro.');
      process.exit(1);
    }
    const wait = code === 0 ? 2000 : 10000;
    console.log(`[horario] robô saiu (código ${code ?? signal}). Religando em ${wait / 1000}s.`);
    setTimeout(start, wait);
  });
}

function stop(reason) {
  if (stopping) return;
  stopping = true;
  console.log(`[horario] ${reason}: desligando o robô.`);
  if (!child) process.exit(0);
  child.kill('SIGTERM');
}

process.on('SIGTERM', () => stop('SIGTERM recebido'));
process.on('SIGINT', () => stop('SIGINT recebido'));

if (janela) {
  const now = new Date();
  const begin = at(janela.start, now);
  const end = at(janela.end, now);
  if (now < begin || now >= end) {
    console.log(`[horario] fora do horário ligado (${process.env.HORARIO_LIGADO}). Saindo sem ligar o robô.`);
    process.exit(0);
  }
  setTimeout(() => stop(`fim do horário ligado (${process.env.HORARIO_LIGADO})`), end - now);
  console.log(`[horario] ligado até ${end.toLocaleTimeString('pt-BR')} (${process.env.HORARIO_LIGADO}).`);
}
start();
