// pm2: mantém o robô rodando 24h e reinicia se cair.
//   npm i -g pm2
//   pm2 start ecosystem.config.cjs
//   pm2 save && pm2 startup   (volta sozinho quando a VPS reinicia)
module.exports = {
  apps: [
    {
      name: 'gabanna-promo',
      script: 'src/index.js',
      instances: 1, // NUNCA mais de 1: duas cópias derrubam a sessão do WhatsApp
      autorestart: true,
      max_restarts: 20,
      restart_delay: 10000,
      kill_timeout: 150000, // espera o post em andamento terminar
      max_memory_restart: '600M',
      env: { NODE_ENV: 'production', TZ: 'America/Sao_Paulo' },
    },
  ],
};
