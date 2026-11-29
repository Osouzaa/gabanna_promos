// Mantém o serviço acordado em hospedagens gratuitas (Render dorme após ~15 min sem acessos).
// O robô chama o próprio endereço PÚBLICO: a requisição sai pela internet e volta,
// então conta como acesso. O Render já passa RENDER_EXTERNAL_URL; em outro lugar use KEEPALIVE_URL.
// Rodando no PC (sem nenhuma das duas variáveis), não faz nada.
const EVERY_MS = Number(process.env.KEEPALIVE_MINUTES || 10) * 60e3;

let timer = null;
let fails = 0;

export function startKeepAlive() {
  const base = process.env.KEEPALIVE_URL || process.env.RENDER_EXTERNAL_URL;
  if (!base) return;
  const url = `${base.replace(/\/+$/, '')}/health`;
  const ping = async () => {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { 'User-Agent': 'gabanna-keepalive' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (fails) console.log('[keepalive] voltou a responder');
      fails = 0;
    } catch (err) {
      fails++;
      console.error(`[keepalive] falhou (${fails}x): ${err.message}`);
    }
  };
  timer = setInterval(ping, EVERY_MS);
  setTimeout(ping, 60e3);
  console.log(`[keepalive] chamando ${url} a cada ${EVERY_MS / 60e3} min`);
}

export function stopKeepAlive() {
  clearInterval(timer);
}
