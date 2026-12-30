// "Estamos ativo": log periódico para saber que o robô está rodando.
// Confere a cada config.heartbeatSeconds (padrão 5; 0 desliga), mas só escreve no log quando algo
// muda ou a cada 5 min: hospedagem cobra ou limita o volume de log.
import { config } from './config.js';

export const heartbeat = { startedAt: Date.now(), lastAt: null, count: 0 };

const LOG_EVERY_MS = 5 * 60e3;
let timer = null;
let logged = { at: 0, status: '' };

/** `info` = função que devolve um resumo curto (ex.: status do WhatsApp e fila). */
export function startHeartbeat(info = () => '') {
  const secs = Number(config.heartbeatSeconds ?? 5);
  if (!secs || secs < 1) return;
  const beat = () => {
    heartbeat.lastAt = Date.now();
    heartbeat.count++;
    const extra = info();
    const status = extra.split(' · ')[0]; // WhatsApp conectado ou não (a fila muda o tempo todo)
    if (status === logged.status && Date.now() - logged.at < LOG_EVERY_MS) return;
    logged = { at: Date.now(), status };
    console.log(`[ativo] estamos ativo · ${new Date(heartbeat.lastAt).toLocaleTimeString('pt-BR')}${extra ? ` · ${extra}` : ''}`);
  };
  beat();
  timer = setInterval(beat, secs * 1000);
  timer.unref(); // não segura o processo aberto no desligamento
}

export function stopHeartbeat() {
  clearInterval(timer);
}
