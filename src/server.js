// Painel local: http://localhost:3000
import express from 'express';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from './paths.js';
import { config, saveConfig } from './config.js';
import { wa, listGroups, reconnectWhatsApp, resetWhatsApp } from './whatsapp.js';
import {
  enqueue, recordCoupon, getQueue, getHistory, removeFromQueue, postedToday, getCoupons, removeCoupon,
  getOffer, updateOffer, pinOffer, getBlocked, releaseBlocked, removeBlocked, getStats,
  expiresAt, expiredToday, pruneQueue, scheduledOffers,
} from './db.js';
import { filters } from './filters.js';
import { buildReport } from './report.js';
import { couponRules, couponKind, cleanCode, applyCouponRules, setCouponInText, COUPON_STORES, UNKNOWN_ACTIONS } from './coupons.js';
import { remoteConfig, remoteState } from './remote.js';

// nomes dos grupos para o relatório (consultar o WhatsApp a cada pedido é pesado)
let groupsCache = { at: 0, list: [] };
async function cachedGroups() {
  if (Date.now() - groupsCache.at > 10 * 60e3) {
    const list = await listGroups();
    if (list.length) groupsCache = { at: Date.now(), list }; // não guarda vazio (WhatsApp desconectado)
  }
  return groupsCache.list;
}
import { addManual, linkInfo } from './sources/manual.js';
import { buildCoupon, couponOffer } from './sources/coupon-post.js';
import { feedView, saveFeedConfig, refreshCoupons, draftCoupon, queueCoupon } from './sources/coupon-feed.js';
import { collectShopee, shopeeShortLink } from './sources/shopee.js';
import { postNext, schedulerState, outgoingQueue } from './scheduler.js';
import { formatOffer, renderTemplate, templateVars, templateFor, DEFAULT_TEMPLATE, TEMPLATE_STORES, TEMPLATE_BLOCKS } from './format.js';
import { cloneStats, MEDIA_DIR, recentSenders, processText } from './clone.js';
import fs from 'node:fs';
import { cardData, renderCard, renderCouponCard, deleteCard } from './card.js';
import { geradorStatus, generateMeliLink, saveGeradorCurl } from './sources/mlgerador.js';
import { saveMedia } from './media.js';
import { heartbeat } from './heartbeat.js';
import { ml, learnMyParams, toMyMlLink } from './sources/mercadolivre.js';

import { renderSite } from './site.js';
import { assets, sendPage, thumbRoute, withVersion } from './assets.js';
import { publicUrl } from './instagram.js';
import { requireAuth, authorize, currentUser, login, logout, inviteInfo, acceptInvite, isAuthenticated, hasAdmin, refreshAuth } from './auth.js';
import { publicRoutes, platformRoutes } from './platform.js';
import { audit } from './audit.js';

/**
 * Pedidos que mudam algo só podem vir do próprio painel: um site de fora não consegue
 * disparar ações usando o seu login (o navegador manda o Origin em pedidos de outros sites).
 */
function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path.startsWith('/hooks/')) return next();
  const origin = req.headers.origin;
  if (origin && origin !== 'null') {
    try {
      if (new URL(origin).host !== req.headers.host) return res.status(403).json({ error: 'Pedido de outro site recusado' });
    } catch {
      return res.status(403).json({ error: 'Pedido inválido' });
    }
  }
  next();
}

export function startServer() {
  // Em hospedagens (Render, Railway etc.) a porta vem de PORT e precisa abrir em 0.0.0.0.
  const port = Number(process.env.PORT) || config.panel.port;
  const host = process.env.PANEL_HOST || (process.env.PORT ? '0.0.0.0' : config.panel.host);
  const local = ['127.0.0.1', 'localhost', '::1'].includes(host);

  const app = express();
  app.disable('x-powered-by');
  app.enable('case sensitive routing'); // /API/... não é /api/...: login, permissões e histórico olham o caminho exato
  app.set('trust proxy', 1); // Render, Railway etc.: HTTPS e IP real vêm do proxy
  // sem senha, para monitoramento (pm2, uptime robot etc.)
  app.get('/health', (_req, res) => res.json({ ok: true, whatsapp: wa.status, queue: getQueue().length }));
  // "estamos ativo": sem senha, para monitoramento
  app.get('/ativo', (_req, res) => {
    const secs = Number(config.heartbeatSeconds ?? 5);
    const late = heartbeat.lastAt && secs ? Date.now() - heartbeat.lastAt > secs * 3000 : false;
    res.status(late ? 503 : 200).json({
      mensagem: late ? 'o log de atividade parou' : 'estamos ativo',
      ultimoLog: heartbeat.lastAt ? new Date(heartbeat.lastAt).toLocaleString('pt-BR') : null,
      logsDesdeQueLigou: heartbeat.count,
      ligadoHa: `${Math.floor((Date.now() - heartbeat.startedAt) / 60000)} min`,
      intervaloSegundos: secs,
      whatsapp: wa.status,
      whatsappErro: wa.status === 'conectado' ? null : wa.lastDisconnect?.reason || null,
      proximaTentativa: wa.nextRetryAt ? new Date(wa.nextRetryAt).toLocaleString('pt-BR') : null,
      fila: getQueue().length,
      postadosHoje: postedToday(),
      ultimoPost: schedulerState.lastPost ? new Date(schedulerState.lastPost).toLocaleString('pt-BR') : null,
      porQueNaoPostou: schedulerState.lastReason,
      ultimoCicloHa: schedulerState.lastTick ? `${Math.round((Date.now() - schedulerState.lastTick) / 1000)} s` : null,
    });
  });
  app.use((_req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN' });
    next();
  });
  app.use(sameOrigin);
  publicRoutes(app); // webhooks de entrada (token na URL) e imagens públicas do Instagram

  const PUBLIC = path.join(ROOT, 'public');
  // apresentação do site: aberta para todo mundo (o painel fica em /painel)
  app.get('/', (_req, res) => res.type('html').send(withVersion(renderSite(publicUrl()))));

  // ---- Login
  app.get('/login', (req, res) => (isAuthenticated(req) ? res.redirect('/painel') : sendPage(res, 'login.html')));
  app.get('/api/invite/:token', inviteInfo); // link de convite: a pessoa cria a própria senha
  app.post('/api/invite/:token', express.json(), acceptInvite);
  app.use(audit); // histórico de alterações (o resumo é gravado quando a resposta termina)
  app.post('/api/login', express.json(), login);
  app.post('/api/logout', (req, _res, next) => ((req.user = currentUser(req)), next()), logout);
  app.get('/api/session', async (req, res) => {
    if (!hasAdmin()) await refreshAuth(); // o administrador pode ter sido criado pelo PowerShell com o painel no ar
    res.json({ authenticated: isAuthenticated(req), hasAdmin: hasAdmin(), user: currentUser(req), setup: hasAdmin() ? undefined : process.env.ADMIN_INVITE ? 'convite' : 'comando' });
  });
  for (const f of ['logo.png', 'favicon.png']) app.get(`/${f}`, (_req, res) => res.sendFile(path.join(PUBLIC, f), { maxAge: '7d' }));
  app.use('/assets', assets);

  app.use(requireAuth);
  app.use('/api', authorize); // papéis da equipe (leitor, operador, administrador)
  app.use(express.json({ limit: '12mb' })); // foto enviada pelo painel vem em base64
  app.get('/painel', (_req, res) => sendPage(res, 'index.html'));
  app.get('/classico', (_req, res) => res.sendFile(path.join(PUBLIC, 'classico.html')));
  app.use(express.static(PUBLIC));
  platformRoutes(app);
  app.use('/media', express.static(MEDIA_DIR));
  app.get('/thumb/:name', thumbRoute);
  const thumb = (o) => (o.imagePath ? `/thumb/${path.basename(o.imagePath)}` : o.imageUrl);

  app.get('/api/status', (_req, res) => {
    res.json({
      whatsapp: { status: wa.status, qr: wa.qr, me: wa.me, lastDisconnect: wa.lastDisconnect, nextRetryAt: wa.nextRetryAt },
      expiry: { maxAgeHours: config.clone.maxAgeHours, couponMaxAgeHours: config.clone.couponMaxAgeHours },
      expiredToday: expiredToday(),
      postedToday: postedToday(),
      queueSize: getQueue().length,
      scheduler: schedulerState,
      posting: config.posting,
      shopeeEnabled: config.shopee.enabled && !!config.shopee.appId,
      sourceGroups: config.clone.sourceGroups,
      clone: cloneStats,
      ml: { ok: !!ml.params, error: ml.error, myLink: config.mercadolivre.myLink, sampleFinalUrl: ml.sampleFinalUrl },
      gerador: geradorStatus(), // só status e conta; o login nunca sai do arquivo
      waitingLink: getQueue().filter((q) => q.waitingLink).length,
      blockedCount: getBlocked().length,
      remote: { ...remoteConfig(), state: remoteState },
      couponRules: couponRules(),
      filters: filters(),
      stores: { shopee: { enabled: !!config.shopee.enabled, configured: !!(config.shopee.appId && config.shopee.secret) }, amazon: { tag: config.amazon.tag || '' } },
    });
  });

  // Botões da conexão. Exigem JSON: um formulário de outro site não consegue disparar.
  const jsonOnly = (req, res, next) => (String(req.headers['content-type']).includes('application/json') ? next() : res.status(415).json({ error: 'Pedido inválido' }));
  app.post('/api/whatsapp/reconnect', jsonOnly, async (_req, res) => {
    await reconnectWhatsApp();
    res.json({ ok: true });
  });
  app.post('/api/whatsapp/reset', jsonOnly, async (_req, res) => {
    await resetWhatsApp();
    res.json({ ok: true });
  });

  app.get('/api/groups', async (_req, res) => {
    try {
      res.json(await listGroups());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/groups', (req, res) => {
    const groups = Array.isArray(req.body.groups) ? req.body.groups : [];
    const sources = Array.isArray(req.body.sourceGroups) ? req.body.sourceGroups : [];
    // um grupo não pode ser fonte e destino ao mesmo tempo (viraria um loop), nem o grupo de controle
    const ctl = remoteConfig().group;
    config.posting.groups = groups.filter((g) => !sources.includes(g) && g !== ctl);
    config.clone.sourceGroups = sources.filter((g) => g !== ctl);
    saveConfig();
    res.json({ ok: true, groups: config.posting.groups, sourceGroups: config.clone.sourceGroups });
  });

  // Mercado Livre: salva seu link de exemplo e aprende seus parâmetros de afiliado.
  app.post('/api/ml-link', async (req, res) => {
    config.mercadolivre.myLink = String(req.body.link || '').trim();
    saveConfig();
    await learnMyParams();
    res.json(ml);
  });

  // Testa a conversão de um link de outro afiliado para o seu.
  // cURL do gerador colado no painel (o login fica só no arquivo do servidor, nunca volta para a página)
  app.post('/api/ml-gerador', (req, res) => {
    try {
      const g = saveGeradorCurl(req.body.curl);
      res.json({ ok: true, gerador: g });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/ml-test', async (req, res) => {
    try {
      const r = await toMyMlLink(String(req.body.url || ''));
      if (!r) return res.json({ error: ml.params || geradorStatus().configured ? 'Não é um link de produto do Mercado Livre' : ml.error });
      if (geradorStatus().configured) {
        // gera o meli.la oficial, igual ao que vai no post
        try {
          const g = await generateMeliLink(r.link);
          return res.json({ ...r, link: g.short, code: g.code, meli: true });
        } catch (err) {
          return res.json({ ...r, error: `Achei o produto, mas o gerador falhou: ${err.message}` });
        }
      }
      res.json(r);
    } catch (err) {
      res.json({ error: err.message });
    }
  });

  // Fila paginada, na ordem em que vai sair (posição 1 = próxima).
  const originOf = (o, names) => (o.clone ? names[o.sourceGroup] || 'grupo copiado' : o.manual ? 'painel ou controle' : 'busca Shopee');
  const groupNames = async () => {
    try {
      return Object.fromEntries((await cachedGroups()).map((g) => [g.id, g.name]));
    } catch {
      return {};
    }
  };
  app.get('/api/queue', async (req, res) => {
    pruneQueue();
    const names = await groupNames();
    const later = scheduledOffers().filter((q) => q.scheduledAt > Date.now());
    const all = [...outgoingQueue(), ...later, ...getQueue().filter((q) => q.waitingLink)];
    const clamp = (v, min, max) => Math.min(Math.max(Math.floor(Number(v)) || min, min), max);
    const pageSize = req.query.pageSize ? clamp(req.query.pageSize, 1, 100) : 10;
    const pages = Math.max(1, Math.ceil(all.length / pageSize));
    const page = clamp(req.query.page, 1, pages);
    const start = (page - 1) * pageSize;
    const items = all
      .slice(start, start + pageSize)
      .map((o, i) => ({ ...o, position: start + i + 1, expiresAt: expiresAt(o), preview: formatOffer(o), thumb: thumb(o), origin: originOf(o, names) }));
    res.json({ items, total: all.length, page, pages });
  });

  // Editar uma oferta da fila antes de sair.
  app.patch('/api/queue/:id', async (req, res) => {
    const o = getOffer(req.params.id);
    if (!o) return res.status(404).json({ error: 'Essa oferta não está mais na fila' });
    const b = req.body || {};
    const money = (v) => {
      if (v === '' || v == null) return null;
      const n = Number(String(v).replace(/[^\d,.]/g, '').replace(/\.(?=\d{3})/g, '').replace(',', '.'));
      return Number.isFinite(n) && n > 0 ? n : null;
    };
    const fields = {};
    if (typeof b.title === 'string' && b.title.trim() && b.title.trim() !== o.title) {
      fields.title = b.title.trim().slice(0, 160);
      fields.productName = fields.title;
    }
    // texto alterado à mão deixa de seguir o modelo e sai exatamente como você escreveu
    const edited = typeof b.text === 'string' && b.text.trim() !== formatOffer(o).trim();
    if (edited) {
      if (!b.text.includes(o.link)) return res.status(400).json({ error: 'O texto precisa continuar com o link da oferta' });
      fields.text = b.text.trim();
      fields.templated = false;
      fields.edited = true;
    }
    if ('price' in b) fields.price = money(b.price);
    if ('oldPrice' in b) fields.oldPrice = money(b.oldPrice);
    if ('coupon' in b) {
      fields.coupon = String(b.coupon || '').trim().toUpperCase() || null;
      // cupom novo: a validade dele conta a partir de agora
      if (fields.coupon && fields.coupon !== String(o.coupon || '').toUpperCase()) fields.couponAt = Date.now();
      if (fields.coupon !== (o.coupon || null)) {
        fields.coupons = null;
        // texto que não segue o modelo: troca o código dentro dele também
        if (o.text && !o.templated && !edited) fields.text = setCouponInText(o.text, o.coupon, fields.coupon, o.link);
      }
    }
    const photo = String(b.imageData || '').match(/^data:image\/(png|jpe?g|webp);base64,(.+)$/);
    if (photo) {
      fields.imagePath = await saveMedia(`manual-${crypto.randomUUID()}`, Buffer.from(photo[2], 'base64'));
      if (o.imagePath) fs.rm(o.imagePath, { force: true }, () => {});
    }
    if (!photo && /^https?:\/\//.test(b.imageUrl || '') && b.imageUrl.trim() !== o.imageUrl) {
      fields.imageUrl = b.imageUrl.trim();
      fields.imagePath = null; // o endereço novo vale mais que a foto da mensagem
      if (o.imagePath) fs.rm(o.imagePath, { force: true }, () => {});
    }
    const p = fields.price ?? o.price;
    const op = 'oldPrice' in fields ? fields.oldPrice : o.oldPrice;
    fields.discount = p && op && op > p ? Math.round((1 - p / op) * 100) : null;
    if (o.clone) fields.discountPct = fields.discount ?? o.discountPct;
    // revisão: o que mudou, de quê para quê (aparece no detalhe do produto)
    const changes = ['title', 'text', 'price', 'oldPrice', 'coupon', 'imageUrl']
      .filter((k) => k in fields && (fields[k] ?? null) !== (o[k] ?? null))
      .map((k) => ({ field: k, from: o[k] ?? null, to: fields[k] ?? null }));
    if (photo) changes.push({ field: 'foto', from: null, to: 'foto nova enviada' });
    if (changes.length) fields.revisions = [...(o.revisions || []), { at: Date.now(), changes }].slice(-30);
    res.json({ ok: true, offer: updateOffer(o.id, fields) });
  });

  app.post('/api/queue/:id/post-now', async (req, res) => {
    res.json(await postNext({ force: true, id: req.params.id }));
  });

  app.post('/api/queue/:id/pin', (req, res) => {
    const o = pinOffer(req.params.id, req.body?.pinned !== false);
    res.json(o ? { ok: true } : { error: 'Essa oferta não está mais na fila' });
  });

  // Barradas: filtros ou produto que não confere. "Postar mesmo assim" manda para o topo da fila.
  app.get('/api/blocked', (_req, res) => {
    res.json(getBlocked().map((o) => ({ ...o, preview: formatOffer(o), thumb: thumb(o) })));
  });
  app.post('/api/blocked/:id/release', (req, res) => {
    // aplica de novo as regras de cupom: o que você classificou depois de barrar já vale
    const r = releaseBlocked(req.params.id, (o) => {
      if (!o.clone || !o.text) return o;
      const rules = applyCouponRules(o.text, o.store);
      const coupons = rules.coupons;
      return { ...o, text: rules.text, coupon: coupons[0] || null, coupons: coupons.length > 1 ? coupons : null };
    });
    res.json(r.error ? r : { ok: true, offer: r.offer });
  });
  app.delete('/api/blocked/:id', (req, res) => {
    removeBlocked(req.params.id);
    res.json({ ok: true });
  });

  // Filtros e prioridade das ofertas automáticas.
  app.get('/api/filters', (_req, res) => res.json(filters()));
  app.post('/api/filters', (req, res) => {
    const b = req.body || {};
    const n = (v, max) => {
      const x = Number(String(v ?? 0).replace(',', '.'));
      return Number.isFinite(x) && x >= 0 && x <= max ? x : null;
    };
    const words = (v) =>
      [...new Set((Array.isArray(v) ? v : String(v || '').split(/[\n,]/)).map((w) => String(w).trim()).filter(Boolean))].slice(0, 200);
    const next = {
      blockWords: words(b.blockWords),
      requireWords: words(b.requireWords),
      minPrice: n(b.minPrice, 1e6),
      maxPrice: n(b.maxPrice, 1e6),
      minDiscount: n(b.minDiscount, 99),
      onlyWithCoupon: !!b.onlyWithCoupon,
      priority: ['recent', 'discount', 'coupon'].includes(b.priority) ? b.priority : 'recent',
    };
    if ([next.minPrice, next.maxPrice, next.minDiscount].includes(null)) return res.status(400).json({ error: 'Preço ou desconto inválido' });
    if (next.maxPrice && next.minPrice && next.maxPrice < next.minPrice) return res.status(400).json({ error: 'O preço máximo precisa ser maior que o mínimo' });
    config.filters = next;
    saveConfig();
    res.json({ ok: true, filters: next });
  });

  // Relatório de desempenho dos últimos N dias.
  app.get('/api/report', async (req, res) => {
    const days = Math.min(Math.max(Number(req.query.days) || 14, 1), 60);
    let names = {};
    try {
      names = Object.fromEntries((await cachedGroups()).map((g) => [g.id, g.name]));
    } catch {}
    res.json(buildReport({ days, history: getHistory(), stats: getStats(), groupNames: names }));
  });

  app.post('/api/queue', async (req, res) => {
    if (!req.body.link || !/^https?:\/\//.test(req.body.link)) {
      return res.status(400).json({ error: 'Link inválido' });
    }
    try {
      const r = await addManual(req.body);
      res.json(r.ok ? r : { ...r, error: r.blocked ? `${r.reason}. A oferta ficou em Barradas: de lá você pode postar mesmo assim.` : 'Esse link já está na fila ou foi postado há pouco' });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Ajustes de postagem pelo painel (valem no próximo minuto, sem reiniciar).
  app.post('/api/posting', (req, res) => {
    const b = req.body || {};
    const int = (v, min, max) => {
      const n = Math.round(Number(v));
      return Number.isFinite(n) && n >= min && n <= max ? n : null;
    };
    const next = {
      intervalMinutes: (() => { const sec = int(b.intervalSeconds ?? Number(b.intervalMinutes) * 60, 20, 14400); return sec === null ? null : sec / 60; })(),
      startHour: int(b.startHour, 0, 23),
      endHour: int(b.endHour, 1, 24),
      maxPerDay: int(b.maxPerDay, 1, 1000),
    };
    if ('instant' in b) next.instant = !!b.instant;
    if ('intervalMaxSeconds' in b) {
      const sec = b.intervalMaxSeconds === '' ? 0 : int(b.intervalMaxSeconds, 0, 14400);
      next.intervalMaxMinutes = sec === null ? null : sec / 60;
    }
    if ('batchSize' in b) next.batchSize = int(b.batchSize || 1, 1, 10);
    if (b.storeShare && typeof b.storeShare === 'object') {
      next.storeShare = Object.fromEntries(COUPON_STORES.map((s) => [s, int(b.storeShare[s] || 0, 0, 100)]).filter(([, v]) => v !== 0));
      if (Object.values(next.storeShare).includes(null)) next.storeShare = null;
    }
    if ('instantIntervalSeconds' in b) next.instantIntervalSeconds = int(b.instantIntervalSeconds, 20, 3600);
    const bad = Object.entries(next).filter(([, v]) => v === null).map(([k]) => k);
    if (bad.length) return res.status(400).json({ error: `Valor inválido: ${bad.join(', ')}. Intervalo 20 s a 4 h (no modo receber e já enviar, 20 s a 1 h), horas 0–24, limite 1–1000.` });
    if (next.endHour <= next.startHour) return res.status(400).json({ error: 'O horário de fim precisa ser depois do início.' });
    Object.assign(config.posting, next);
    saveConfig();
    res.json({ ok: true, posting: config.posting });
  });

  // Validade das ofertas na fila.
  app.post('/api/expiry', (req, res) => {
    const hours = (v) => {
      const x = Number(String(v ?? '').replace(',', '.'));
      return Number.isFinite(x) && x >= 0.25 && x <= 72 ? x : null;
    };
    const maxAgeHours = hours(req.body?.maxAgeHours);
    const couponMaxAgeHours = hours(req.body?.couponMaxAgeHours);
    if (maxAgeHours === null || couponMaxAgeHours === null) return res.status(400).json({ error: 'A validade precisa ficar entre 0,25 e 72 horas.' });
    Object.assign(config.clone, { maxAgeHours, couponMaxAgeHours });
    saveConfig();
    res.json({ ok: true, maxAgeHours, couponMaxAgeHours, removed: pruneQueue() });
  });

  // "Buscar dados": título, preço, desconto, foto e seu link a partir de um link colado.
  app.post('/api/link-info', async (req, res) => {
    const url = String(req.body.link || '').trim();
    if (!/^https?:\/\//.test(url)) return res.status(400).json({ error: 'Link inválido' });
    try {
      res.json(await linkInfo(url));
    } catch (err) {
      res.status(422).json({ error: err.message });
    }
  });

  // Prévia do card de uma oferta da fila (a mesma imagem que vai no post).
  app.get('/api/card/:id', async (req, res) => {
    const offer = getQueue().find((q) => q.id === req.params.id) || getBlocked().find((q) => q.id === req.params.id);
    if (!offer) return res.status(404).json({ error: 'Oferta não está mais na fila' });
    if (offer.kind === 'cupom') {
      try {
        const file = await renderCouponCard({ ...offer, id: `preview-${offer.id}` });
        return res.sendFile(file, () => deleteCard(file));
      } catch (err) {
        return res.status(500).json({ error: err.message });
      }
    }
    const data = cardData(offer);
    if (!data.price) return res.status(422).json({ error: 'Sem preço: essa oferta vai com a foto original, sem card' });
    try {
      const file = await renderCard({ ...data, id: `preview-${offer.id}` });
      res.sendFile(file, () => deleteCard(file));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/queue/:id', (req, res) => {
    removeFromQueue(req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/post-now', async (_req, res) => {
    res.json(await postNext({ force: true }));
  });

  app.post('/api/search-now', async (_req, res) => {
    res.json({ added: await collectShopee() });
  });

  app.get('/api/history', (_req, res) => res.json(getHistory().slice(0, 100).map((o) => ({ ...o, thumb: thumb(o) }))));

  // Pessoas de quem copiar (vazio = todo mundo dos grupos "Copiar de").
  app.get('/api/senders', (_req, res) => {
    res.json({
      allowed: config.clone.sourceSenders,
      recent: [...recentSenders.values()].sort((a, b) => b.at - a.at),
    });
  });
  app.post('/api/senders', (req, res) => {
    const list = Array.isArray(req.body.senders) ? req.body.senders : [];
    config.clone.sourceSenders = [...new Set(list.map((s) => String(s).replace(/\D/g, '')).filter((s) => s.length >= 8))];
    saveConfig();
    res.json({ ok: true, allowed: config.clone.sourceSenders });
  });

  // ---- Regras de cupom: seu cupom por loja, cupons de outros afiliados (trocar) e proibidos (apagar)
  const codeList = (v) => [...new Set((Array.isArray(v) ? v : String(v || '').split(/[\n,]/)).map(cleanCode).filter((c) => c.length >= 3))].slice(0, 300);
  app.get('/api/coupon-rules', (_req, res) => {
    const r = couponRules();
    res.json({ ...r, stores: COUPON_STORES, storeRules: r.stores });
  });
  app.post('/api/coupon-rules', (req, res) => {
    const b = req.body || {};
    const current = couponRules();
    const mine = {};
    const stores = {};
    for (const s of COUPON_STORES) {
      mine[s] = cleanCode(b.mine?.[s]);
      const st = b.storeRules?.[s];
      stores[s] = !st
        ? current.stores[s]
        : {
            unknown: UNKNOWN_ACTIONS.includes(st.unknown) ? st.unknown : 'keep',
            exclusiveWords: [...new Set((Array.isArray(st.exclusiveWords) ? st.exclusiveWords : []).map((w) => String(w).trim().slice(0, 40)).filter((w) => w.length >= 3))].slice(0, 50),
          };
    }
    const replace = codeList(b.replace);
    const remove = codeList(b.remove).filter((c) => !replace.includes(c));
    const keep = codeList(b.keep ?? current.keep).filter((c) => !replace.includes(c) && !remove.includes(c));
    const own = Object.values(mine).filter(Boolean);
    if (own.some((c) => replace.includes(c) || remove.includes(c))) return res.status(400).json({ error: 'Seu próprio cupom não pode estar na lista de troca nem na de proibidos' });
    config.couponRules = { mine, keep, replace, remove, stores };
    saveConfig();
    res.json({ ok: true, rules: config.couponRules });
  });
  // Botões da lista "Cupons encontrados": marca um código como de outro afiliado, exclusivo, público ou sem regra.
  app.post('/api/coupons/:code/kind', (req, res) => {
    const code = cleanCode(req.params.code);
    const kind = req.body?.kind;
    if (!code || !['replace', 'remove', 'keep', 'reset'].includes(kind)) return res.status(400).json({ error: 'Pedido inválido' });
    const r = couponRules();
    for (const list of ['keep', 'replace', 'remove']) r[list] = r[list].filter((c) => c !== code);
    if (kind !== 'reset') r[kind].push(code);
    config.couponRules = r;
    saveConfig();
    res.json({ ok: true, kind: couponKind(code) });
  });

  // ---- Página Cupons: prévia e envio de um post de cupom
  /** A imagem que vai sair se você não escolher outra, pronta para o <img> da prévia. */
  const couponImage = async (built) => {
    let file = null;
    try {
      file = await renderCouponCard({ store: built.store, title: built.title, coupons: built.coupons.map((c) => c.code), benefits: built.coupons });
      return `data:image/jpeg;base64,${(await fs.promises.readFile(file)).toString('base64')}`;
    } catch (err) {
      console.error('[card] prévia do cupom:', err.message);
      return null;
    } finally {
      deleteCard(file);
    }
  };
  app.post('/api/coupon-post/preview', async (req, res) => {
    try {
      const built = await buildCoupon({ ...req.body, finalLink: undefined });
      res.json({ text: built.text, link: built.link, warning: built.warning, image: await couponImage(built) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.post('/api/coupon-post', async (req, res) => {
    const b = req.body || {};
    try {
      const built = await buildCoupon(b);
      const offer = await couponOffer(built, b);
      const now = !!b.postNow && !offer.scheduledAt;
      if (!enqueue({ ...offer, skipApproval: now })) {
        if (offer.imagePath) fs.rm(offer.imagePath, { force: true }, () => {});
        return res.status(409).json({ error: 'Esse cupom já está na fila' });
      }
      // guarda na lista de cupons, para reutilizar depois
      for (const c of built.coupons) recordCoupon({ code: c.code, store: built.store, title: c.benefit || offer.title, link: built.link });
      const q = getQueue().find((o) => o.key === offer.key);
      const sent = now ? await postNext({ force: true, id: q.id }) : null;
      res.json({ ok: true, pending: q.approval === 'pending', sent: sent && { ok: sent.ok, reason: sent.reason || null } });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Cupons encontrados sozinhos (Pelando)
  app.get('/api/coupon-feed', (_req, res) => res.json(feedView()));
  app.post('/api/coupon-feed/config', (req, res) => {
    saveFeedConfig(req.body || {});
    res.json({ ok: true, ...feedView() });
  });
  app.post('/api/coupon-feed/refresh', async (_req, res) => {
    await refreshCoupons();
    res.json(feedView());
  });
  app.post('/api/coupon-feed/:id/draft', async (req, res) => {
    try {
      const { form, built, warning } = await draftCoupon(req.params.id);
      res.json({ form, text: built.text, link: built.link, warning, image: await couponImage(built) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.post('/api/coupon-feed/:id/send', async (req, res) => {
    try {
      const postNow = !!req.body?.postNow;
      const r = await queueCoupon(req.params.id, { postNow });
      if (!r.ok) return res.status(409).json({ error: r.error });
      const sent = postNow ? await postNext({ force: true, id: r.queueId }) : null;
      res.json({ ok: true, warning: r.warning, sent: sent && { ok: sent.ok, reason: sent.reason || null } });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ---- Modelo do post, por loja
  const templateView = () => ({
    stores: TEMPLATE_STORES,
    default: DEFAULT_TEMPLATE,
    templates: Object.fromEntries(TEMPLATE_STORES.map((s) => [s, templateFor(s)])),
    blocks: Object.fromEntries(TEMPLATE_BLOCKS.map((k) => [k, config.message.blocks?.[k] !== false])),
  });
  app.get('/api/template', (_req, res) => res.json(templateView()));
  const validTemplate = (t) => typeof t === 'string' && t.includes('{link}') && t.length <= 2000;
  const blockFlags = (b) => Object.fromEntries(TEMPLATE_BLOCKS.map((k) => [k, b?.[k] !== false]));
  app.post('/api/template', (req, res) => {
    const templates = {};
    for (const s of TEMPLATE_STORES) {
      const t = String(req.body?.templates?.[s] ?? '').replace(/\r/g, '').trim();
      if (t && !validTemplate(t)) return res.status(400).json({ error: `O modelo de ${s} precisa ter {link} e no máximo 2000 caracteres` });
      templates[s] = t === DEFAULT_TEMPLATE.trim() ? '' : t; // igual ao padrão: segue o padrão
    }
    config.message.templates = templates;
    config.message.blocks = blockFlags(req.body?.blocks);
    saveConfig();
    res.json({ ok: true, ...templateView() });
  });
  app.post('/api/template/preview', (req, res) => {
    const store = TEMPLATE_STORES.includes(req.body?.store) ? req.body.store : TEMPLATE_STORES[0];
    const template = String(req.body?.template || '').replace(/\r/g, '') || DEFAULT_TEMPLATE;
    const sample = {
      store, title: 'Tênis esportivo unissex para caminhada', price: 126.75, oldPrice: 229.99, coupon: 'SEU10',
      installments: { count: 3, value: 42.25, noInterest: true }, link: 'https://exemplo.com/seu-link',
    };
    res.json({ text: renderTemplate(template, templateVars(sample), blockFlags(req.body?.blocks)) });
  });

  // "Testar mensagem": valida como se tivesse chegado num grupo, sem gravar nem postar
  app.post('/api/simulate', async (req, res) => {
    const text = String(req.body?.text || '').slice(0, 5000);
    try {
      const r = await processText({ text });
      res.json({ action: r.action, reason: r.reason || null, checks: r.checks, post: r.offer ? formatOffer(r.offer) : null });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Lojas: Shopee (API de afiliados) e Amazon (tag de associado).
  // O Secret da Shopee nunca volta para a página: só "configurado" ou não.
  const storesView = () => {
    const s = config.shopee;
    return {
      shopee: {
        enabled: !!s.enabled, appId: s.appId || '', hasSecret: !!s.secret, keywords: s.keywords || [],
        minDiscount: s.minDiscount, minCommissionPct: Math.round((s.minCommissionRate || 0) * 1000) / 10,
        minSales: s.minSales, minRating: s.minRating, searchEveryMinutes: s.searchEveryMinutes,
        lastSearch: schedulerState.lastSearch || null, test: shopeeTest,
      },
      amazon: { tag: config.amazon.tag || '' },
    };
  };
  let shopeeTest = null; // resultado do último teste das credenciais
  app.get('/api/stores', (_req, res) => res.json(storesView()));
  app.post('/api/stores/shopee', async (req, res) => {
    const b = req.body || {};
    const num = (v, min, max) => {
      const x = Number(String(v ?? '').replace(',', '.'));
      return Number.isFinite(x) && x >= min && x <= max ? x : null;
    };
    const appId = String(b.appId ?? config.shopee.appId ?? '').trim();
    const secret = String(b.secret || '').trim() || config.shopee.secret || '';
    const next = {
      enabled: !!b.enabled,
      appId,
      secret,
      keywords: [...new Set((Array.isArray(b.keywords) ? b.keywords : []).map((k) => String(k).trim()).filter(Boolean))].slice(0, 50),
      minDiscount: num(b.minDiscount, 0, 99),
      minCommissionRate: (() => { const p = num(b.minCommissionPct, 0, 100); return p === null ? null : p / 100; })(),
      minSales: num(b.minSales, 0, 1e7),
      minRating: num(b.minRating, 0, 5),
      searchEveryMinutes: num(b.searchEveryMinutes, 10, 1440),
    };
    const bad = ['minDiscount', 'minCommissionRate', 'minSales', 'minRating', 'searchEveryMinutes'].filter((k) => next[k] === null);
    if (bad.length) return res.status(400).json({ error: 'Confira os números: desconto 0–99%, comissão 0–100%, nota 0–5, busca a cada 10 a 1440 min.' });
    if (appId && !/^\d{5,20}$/.test(appId)) return res.status(400).json({ error: 'O App ID da Shopee tem só números' });
    if (next.enabled && (!appId || !secret)) return res.status(400).json({ error: 'Para ligar, preencha o App ID e o Secret da Shopee' });
    if (next.enabled && !next.keywords.length) return res.status(400).json({ error: 'Coloque pelo menos uma palavra para buscar' });
    const credsChanged = appId !== config.shopee.appId || secret !== config.shopee.secret;
    Object.assign(config.shopee, next);
    saveConfig();
    // confere as credenciais gerando um link de teste
    if (appId && secret && (credsChanged || b.test)) {
      try {
        await shopeeShortLink('https://shopee.com.br/');
        shopeeTest = { ok: true, at: Date.now() };
      } catch (err) {
        shopeeTest = { ok: false, error: err.message, at: Date.now() };
      }
    }
    res.json({ ok: true, ...storesView() });
  });
  app.post('/api/stores/amazon', (req, res) => {
    const tag = String(req.body?.tag || '').trim();
    if (tag && !/^[A-Za-z0-9_-]{3,64}$/.test(tag)) return res.status(400).json({ error: 'Tag inválida. Ela parece com "seunome-20".' });
    config.amazon.tag = tag;
    saveConfig();
    res.json({ ok: true, ...storesView(), sample: tag ? `https://www.amazon.com.br/dp/B0EXEMPLO1?tag=${encodeURIComponent(tag)}` : null });
  });

  // ---- Controle pelo WhatsApp
  app.get('/api/remote', (_req, res) => res.json({ ...remoteConfig(), state: remoteState }));
  app.post('/api/remote', (req, res) => {
    const enabled = !!req.body?.enabled;
    const group = String(req.body?.group || '').trim();
    if (group && !/@g\.us$/.test(group)) return res.status(400).json({ error: 'Grupo inválido' });
    if (enabled && !group) return res.status(400).json({ error: 'Escolha o grupo de controle' });
    if (group && (config.posting.groups.includes(group) || config.clone.sourceGroups.includes(group))) {
      return res.status(400).json({ error: 'Esse grupo já é de postagem ou de cópia. Use um grupo só seu, separado.' });
    }
    config.remote = { enabled, group };
    saveConfig();
    res.json({ ok: true, remote: config.remote });
  });

  // Pausar ou ligar a postagem automática (o "postar agora" continua funcionando).
  app.post('/api/posting/paused', (req, res) => {
    config.posting.paused = !!req.body?.paused;
    saveConfig();
    res.json({ ok: true, paused: config.posting.paused });
  });

  app.get('/api/coupons', (_req, res) => res.json(getCoupons().map((c) => ({ ...c, kind: couponKind(c.code) }))));
  app.delete('/api/coupons/:code', (req, res) => {
    removeCoupon(req.params.code);
    res.json({ ok: true });
  });

  return new Promise((resolve) => {
    // Express 5 chama este callback também quando dá erro (ex.: porta ocupada).
    const server = app.listen(port, host, (err) => {
      if (err) {
        if (err.code === 'EADDRINUSE') {
          // quase sempre é OUTRO robô já rodando: se este conectasse no WhatsApp, derrubaria o outro
          console.error(`\n[painel] A porta ${port} já está em uso: provavelmente o robô JÁ ESTÁ RODANDO em outra janela.`);
          console.error('[painel] Feche a outra janela (Ctrl+C) antes de iniciar de novo. Saindo sem conectar no WhatsApp.\n');
        } else {
          console.error('[painel] não abriu:', err.message);
        }
        process.exit(1);
      }
      console.log(`[painel] http://${local ? 'localhost' : host}:${port}${hasAdmin() ? '' : ' (sem administrador: rode npm run admin ou defina ADMIN_INVITE)'}`);
      resolve(server);
    });
  });
}
