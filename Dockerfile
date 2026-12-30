# Imagem para qualquer hospedagem com Docker (Railway, Fly, VPS...).
# Variáveis: DATABASE_URL (Postgres), SESSION_SECRET e, se tiver domínio, PUBLIC_URL.
FROM node:24-slim

ENV NODE_ENV=production TZ=America/Sao_Paulo
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY public ./public
# npm run admin (cria o administrador do painel)
COPY scripts/admin.js ./scripts/admin.js
COPY config.example.json ./

# sem DATABASE_URL, os dados ficam em SQLite aqui (monte um volume em /data)
ENV STORAGE_DIR=/data
RUN mkdir -p /data && chown node:node /data
USER node

EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=5s --start-period=60s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# tempo para terminar o post em andamento antes de desligar (docker stop -t 150)
STOPSIGNAL SIGTERM
CMD ["node", "src/index.js"]
