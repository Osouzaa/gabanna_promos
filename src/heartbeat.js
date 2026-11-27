// "Estamos ativo": log periódico para saber que o robô está rodando.
// Intervalo em config.heartbeatSeconds (padrão 5; 0 desliga o log).
import { config } from './config.js';

export const heartbeat = { startedAt: Date.now(), lastAt: null, count: 0 };

let timer = null;

/** `info` = função que devolve um resumo curto (ex.: status do WhatsApp e fila). */
export function startHeartbeat(info = () => '') {
  const secs = Number(config.heartbeatSeconds ?? 5);
  if (!secs || secs < 1) return;
  const beat = () => {
    heartbeat.lastAt = Date.now();
    heartbeat.count++;
    const extra = info();
    console.log(`[ativo] estamos ativo · ${new Date(heartbeat.lastAt).toLocaleTimeString('pt-BR')}${extra ? ` · ${extra}` : ''}`);
  };
  beat();
  timer = setInterval(beat, secs * 1000);
  timer.unref(); // não segura o processo aberto no desligamento
}

export function stopHeartbeat() {
  clearInterval(timer);
}
