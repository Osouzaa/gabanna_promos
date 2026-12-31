// Rotas da plataforma (painel novo): visão geral, aprovação, produtos, prévia do WhatsApp,
// grupos com mensagem própria, conexões (OAuth), webhooks, Instagram e configuração avançada.
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { config, saveConfig, replaceConfig, loadConfig, DEFAULTS } from './config.js';
import { wa, listGroups } from './whatsapp.js';
import {
  getQueue, getBlocked, getHistory, getStats, postedToday, expiredToday, scheduledOffers,
  pendingOffers, approveOffer, rejectOffer, enqueue, addBlocked, expiresAt,
} from './db.js';
import { storeInfo, searchOffers, offerFacets, loadEvents, loadOfferEvents, loadOffer, dumpAll, restoreAll, checkBackup } from './store.js';
import { bus, recentEvents, EVENT_TYPES, emit } from './events.js';
import { buildReport } from './report.js';
import { schedulerState, outgoingQueue, nextPostAt } from './scheduler.js';
import { formatOffer, formatForGroup, groupAccepts, renderTemplate, templateVars, TEMPLATE_STORES } from './format.js';
import { processText } from './clone.js';
import { alertsView, pushAlert } from './alerts.js';
import { addManual } from './sources/manual.js';
import { saveGeradorCurl, geradorStatus } from './sources/mlgerador.js';
import { learnMyParams } from './sources/mercadolivre.js';
import { toMagaluLink } from './sources/manual.js';
import { siteLink } from './site.js';
import { clickRoute, clicksReport, trackedGroups, canTrack } from './clicks.js';
import { COUPON_STORES } from './coupons.js';
import { parseSequence, restartSequence, sequencePosition, activeSteps } from './sequence.js';
import { radarView, runRadar, saveRadarConfig, pelandoRecent } from './sources/radar.js';
import {
  connectionsView, newState, consumeState, setMlApp, mlAuthUrl, mlCallback, disconnectMl, setMagalu,
} from './connections.js';
import {
  igStatus, setInstagramApp, instagramAuthUrl, instagramCallback, setInstagramToken, disconnectInstagram,
  publishToInstagram, stageInstagramImage, captionFor, rememberOrigin, publicUrl, PUBLIC_DIR,
  igProfile, igMedia, igPosts, igDiagnose, igQuota, dailyLimit,
} from './instagram.js';
import { offerImage, deleteCard } from './card.js';
import {
  webhooksView, addOutgoing, updateOutgoing, removeOutgoing, testOutgoing,
  addIncoming, updateIncoming, removeIncoming, incomingByToken, countIncoming,
} from './webhooks.js';
import { listUsers, addUser, updateUser, removeUser, setOwnPassword, adminPage, ROLES } from './auth.js';

const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const photo = (o) => (o.imagePath && fs.existsSync(o.imagePath) ? `/media/${path.basename(o.imagePath)}` : o.imageUrl || null);
const thumb = (o) => (o.imagePath && fs.existsSync(o.imagePath) ? `/thumb/${path.basename(o.imagePath)}` : o.imageUrl || null);
const originOf = (o) => (o.radar ? 'radar' : o.webhook ? 'webhook' : o.clone ? 'grupo' : o.manual ? 'painel' : 'busca');
const fail = (res, err, code = 400) => res.status(code).json({ error: err.message || String(err) });
const today0 = () => new Date().setHours(0, 0, 0, 0);

let groupsCache = { at: 0, list: [] };
export async function cachedGroups(force = false) {
  if (force || Date.now() - groupsCache.at > 5 * 60e3) {
    try {
      const list = await listGroups();
      if (list.length) groupsCache = { at: Date.now(), list };
    } catch {}
  }
  return groupsCache.list;
}
const groupName = (jid) => groupsCache.list.find((g) => g.id === jid)?.name || config.groupSettings?.[jid]?.name || jid.split('@')[0];

const requestOrigin = (req) => `${req.protocol}://${req.get('host')}`;
const redirectUri = (req, provider) => `${publicUrl() || requestOrigin(req)}/oauth/${provider}/callback`;

/** Rotas abertas (sem login): webhooks de entrada e imagens públicas para o Instagram. */
export function publicRoutes(app) {
  app.get('/r/:code', clickRoute); // clique num link de oferta: conta e manda para a loja
  app.get('/p/:name', (req, res) => {
    if (!/^[a-f0-9]{32}\.jpg$/.test(req.params.name)) return res.status(404).end();
    res.sendFile(path.join(PUBLIC_DIR, req.params.name), (err) => err && !res.headersSent && res.status(404).end());
  });

  const hook = express.Router();
  hook.use(express.json({ limit: '1mb' }));
  hook.get('/:token', (req, res) => {
    const h = incomingByToken(req.params.token);
    if (!h) return res.status(404).json({ error: 'Endpoint não encontrado' });
    res.json({ ok: true, name: h.name, message: 'Endpoint ativo. Mande um POST com { "link": "..." } ou { "text": "..." }.' });
  });
  hook.post('/:token', async (req, res) => {
    const h = incomingByToken(req.params.token);
    if (!h) return res.status(404).json({ error: 'Endpoint não encontrado' });
    const b = req.body || {};
    const items = (Array.isArray(b) ? b : Array.isArray(b.offers) ? b.offers : [b]).slice(0, 20);
    const flags = { webhook: h.name, ...(h.approval === 'skip' ? { skipApproval: true } : h.approval === 'require' ? { forceApproval: true } : {}) };
    const results = [];
    for (const it of items) {
      try {
        results.push(await receive(it, flags));
      } catch (err) {
        results.push({ ok: false, status: 'error', reason: err.message });
      }
    }
    countIncoming(h, results.filter((r) => r.ok).length);
    res.status(results.some((r) => r.ok) ? 201 : 422).json({ ok: results.some((r) => r.ok), results });
  });
  app.use('/hooks/in', hook);
}

/** Uma oferta vinda de webhook: com link (e dados) ou só o texto de uma mensagem de promoção. */
async function receive(it, flags) {
  if (!it || typeof it !== 'object') return { ok: false, status: 'error', reason: 'Item inválido' };
  if (it.text && !it.link) {
    const r = await processText({ text: String(it.text).slice(0, 5000) });
    if (r.action === 'ignored') return { ok: false, status: 'ignored', reason: r.reason };
    const offer = { ...r.offer, ...flags, sourceGroup: null };
    if (r.action === 'blocked') {
      addBlocked(offer, r.reason);
      return { ok: true, status: 'blocked', reason: r.reason };
    }
    if (!enqueue(offer)) return { ok: false, status: 'duplicate', reason: 'Já está na fila ou foi postada há pouco' };
    const q = getQueue().at(-1);
    return { ok: true, id: q.id, status: q.approval === 'pending' ? 'pending' : 'queued' };
  }
  const link = String(it.link || it.url || '').trim();
  if (!/^https?:\/\//.test(link)) return { ok: false, status: 'error', reason: 'Mande "link" (https://...) ou "text"' };
  const input = {
    link,
    title: it.title ? String(it.title).slice(0, 160) : undefined,
    price: it.price,
    oldPrice: it.oldPrice ?? it.old_price,
    coupon: it.coupon ? String(it.coupon).slice(0, 30) : undefined,
    imageUrl: it.imageUrl ?? it.image_url ?? it.image,
    scheduledAt: it.scheduledAt ? Date.parse(it.scheduledAt) || undefined : undefined,
  };
  const r = await addManual(input, { flags });
  if (r.blocked) return { ok: true, status: 'blocked', reason: r.reason };
  if (!r.ok) return { ok: false, status: 'duplicate', reason: 'Já está na fila ou foi postada há pouco' };
  const q = getQueue().find((x) => x.key === r.offer.key);
  return { ok: true, id: q?.id, status: q?.approval === 'pending' ? 'pending' : 'queued', store: r.offer.store, link: r.offer.link };
}

export function platformRoutes(app) {
  const api = express.Router({ caseSensitive: true });

  // lembra o endereço público (usado pelo Instagram e pelo OAuth)
  api.use((req, _res, next) => {
    rememberOrigin(requestOrigin(req));
    next();
  });

  // ---- Tempo real: eventos chegam no painel na hora ----------------------------------------
  api.get('/stream', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const send = (e) => res.write(`event: activity\ndata: ${JSON.stringify(e)}\n\n`);
    bus.on('event', send);
    const ping = setInterval(() => res.write(': ping\n\n'), 25e3);
    req.on('close', () => {
      bus.off('event', send);
      clearInterval(ping);
    });
  });

  // ---- Visão geral --------------------------------------------------------------------------
  api.get('/overview', async (req, res) => {
    await cachedGroups();
    const names = Object.fromEntries(groupsCache.list.map((g) => [g.id, g.name]));
    const days = Math.min(Math.max(Number(req.query.days) || 14, 1), 60);
    const report = buildReport({ days, history: getHistory(), stats: getStats(), groupNames: names });
    const ready = outgoingQueue();
    const events = recentEvents().length >= 20 ? recentEvents().slice(0, 40) : await loadEvents({ limit: 40 });
    const conns = connectionsView();
    const t0 = today0();
    res.json({
      platform: { name: config.platform?.name || 'Gabanna Promos', version: VERSION, db: storeInfo.kind, dbWrites: storeInfo.writes, dbFailures: storeInfo.failures, startedAt: Date.now() - process.uptime() * 1000 },
      whatsapp: { status: wa.status, me: wa.me ? String(wa.me).split(':')[0].split('@')[0] : null, lastDisconnect: wa.lastDisconnect },
      kpis: {
        postedToday: postedToday(),
        maxPerDay: config.posting.maxPerDay,
        ready: ready.length,
        pending: pendingOffers().length,
        scheduled: scheduledOffers().filter((q) => q.scheduledAt > Date.now()).length,
        blocked: getBlocked().length,
        expiredToday: expiredToday(),
        rejectedToday: getHistory().filter((h) => h.result === 'rejeitado' && h.postedAt >= t0).length,
        groups: config.posting.groups.length,
        sources: config.clone.sourceGroups.length,
      },
      scheduler: {
        paused: !!config.posting.paused,
        instant: !!config.posting.instant,
        approval: config.posting.approval || 'off',
        nextPostAt: wa.status === 'conectado' ? nextPostAt() : null,
        lastPost: schedulerState.lastPost,
        lastReason: schedulerState.lastReason,
        window: [config.posting.startHour, config.posting.endHour],
        intervalMinutes: config.posting.intervalMinutes,
        instantIntervalSeconds: config.posting.instantIntervalSeconds,
      },
      upNext: ready.slice(0, 4).map((o) => ({ id: o.id, title: o.title, store: o.store, price: o.price, oldPrice: o.oldPrice, coupon: o.coupon, thumb: thumb(o), origin: originOf(o) })),
      report,
      connections: Object.fromEntries(Object.entries(conns).map(([k, v]) => [k, v.health])),
      events,
    });
  });

  api.get('/events', async (req, res) => {
    res.json(await loadEvents({ limit: Math.min(Number(req.query.limit) || 100, 500), type: String(req.query.type || '') }));
  });

  // ---- Radar de ofertas -----------------------------------------------------------------------
  api.get('/radar', (_req, res) => res.json(radarView()));
  api.post('/radar/settings', (req, res) => res.json({ ok: true, config: saveRadarConfig(req.body || {}) }));
  api.post('/radar/run', async (_req, res) => {
    const r = await runRadar({ manual: true });
    res.status(r.error && !r.results ? 409 : 200).json(r);
  });
  // testa se o site responde, sem gravar nada
  api.get('/radar/test', async (_req, res) => {
    try {
      const list = await pelandoRecent();
      res.json({ ok: true, count: list.length, sample: list.slice(0, 5) });
    } catch (err) {
      res.status(502).json({ ok: false, error: err.message });
    }
  });

  // ---- Aprovação ----------------------------------------------------------------------------
  const view = (o) => ({ ...o, preview: formatOffer(o), thumb: thumb(o), expiresAt: expiresAt(o), origin: originOf(o) });
  api.get('/approvals', (_req, res) => res.json(pendingOffers().map(view)));
  api.post('/approvals/:id/approve', (req, res) => {
    const o = approveOffer(req.params.id, { top: !!req.body?.top });
    res.status(o ? 200 : 404).json(o ? { ok: true } : { error: 'Essa oferta não está mais esperando' });
  });
  api.post('/approvals/:id/reject', (req, res) => {
    const o = rejectOffer(req.params.id, String(req.body?.reason || '').slice(0, 200));
    res.status(o ? 200 : 404).json(o ? { ok: true } : { error: 'Essa oferta não está mais esperando' });
  });
  api.post('/approvals/bulk', (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : pendingOffers().map((o) => o.id);
    const action = req.body?.action === 'reject' ? rejectOffer : approveOffer;
    res.json({ ok: true, done: ids.filter((id) => action(id)).length });
  });
  api.post('/settings/approval', (req, res) => {
    const mode = req.body?.mode;
    if (!['off', 'auto', 'all'].includes(mode)) return res.status(400).json({ error: 'Modo inválido' });
    config.posting.approval = mode;
    saveConfig();
    // desligou a aprovação: o que estava esperando entra na fila
    if (mode === 'off') for (const o of pendingOffers()) approveOffer(o.id);
    res.json({ ok: true, mode });
  });

  // ---- Produtos (catálogo no banco) ------------------------------------------------------------
  // rastro de uma oferta: de onde veio, verificações, revisões, como saiu em cada grupo e eventos
  api.get('/products/:id/trace', async (req, res) => {
    const id = req.params.id;
    const o = getQueue().find((q) => q.id === id) || getBlocked().find((q) => q.id === id) || getHistory().find((q) => q.id === id) || (await loadOffer(id));
    if (!o) return res.status(404).json({ error: 'Oferta não encontrada' });
    await cachedGroups();
    const events = await loadOfferEvents(id);
    res.json({
      origin: originOf(o),
      source: o.radar ? { kind: 'radar', name: o.radar, url: o.radarUrl } : o.webhook ? { kind: 'webhook', name: o.webhook } : o.clone && o.sourceGroup ? { kind: 'grupo', name: groupName(o.sourceGroup) } : null,
      sourceUrl: o.sourceUrl || null,
      originalText: o.originalText || null,
      checks: o.checks || [],
      couponChanges: o.couponChanges || [],
      revisions: o.revisions || [],
      approval: o.approval || null,
      sent: (o.sentTo || []).map((jid) => ({ jid, name: groupName(jid), text: o.groupTexts?.[jid] || o.text || null })),
      events,
    });
  });

  api.get('/products', async (req, res) => {
    const q = req.query;
    const page = Math.max(1, Number(q.page) || 1);
    const pageSize = Math.min(Math.max(Number(q.pageSize) || 24, 1), 100);
    const r = await searchOffers({ q: String(q.q || '').slice(0, 80), status: String(q.status || ''), store: String(q.store || ''), origin: String(q.origin || ''), sort: String(q.sort || ''), page, pageSize });
    res.json({ ...r, page, pages: Math.max(1, Math.ceil(r.total / pageSize)), facets: await offerFacets(), items: r.items.map((o) => ({ ...o, thumb: thumb(o), origin: originOf(o) })) });
  });

  // ---- Sequência de lojas ("3 Shopee, depois 5 Mercado Livre") ----
  api.get('/sequence', (_req, res) => {
    const conns = connectionsView();
    const health = { 'Mercado Livre': conns.mercadolivre.health, Shopee: conns.shopee.health, Amazon: conns.amazon.health, Magalu: conns.magalu.health };
    const queue = outgoingQueue();
    const t0 = today0();
    const today = getHistory().filter((h) => h.result === 'ok' && h.postedAt >= t0);
    const count = (list, store) => list.filter((o) => o.store === store).length;
    const { enabled = false, steps = [] } = config.posting.sequence || {};
    res.json({
      enabled,
      steps,
      position: activeSteps().length ? sequencePosition() : null,
      stores: COUPON_STORES.map((store) => ({ store, connected: health[store] !== 'off', queued: count(queue, store), postedToday: count(today, store) })),
      preview: queue.slice(0, 12).map((o) => ({ title: o.title, store: o.store, ahead: !!(o.pinnedAt || o.manual) })),
    });
  });
  api.post('/sequence', (req, res) => {
    let next;
    try {
      next = parseSequence(req.body);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    const changed = JSON.stringify(next) !== JSON.stringify(config.posting.sequence);
    config.posting.sequence = next;
    saveConfig();
    if (changed) restartSequence();
    res.json({ ok: true, ...next });
  });

  // ---- Cliques nos links das ofertas ----
  api.get('/clicks', async (req, res) => {
    await cachedGroups();
    const r = clicksReport(Math.min(Math.max(Number(req.query.days) || 7, 1), 90));
    for (const [jid, g] of Object.entries(r.groups)) g.name = groupName(jid);
    const on = trackedGroups();
    const base = publicUrl() || requestOrigin(req);
    res.json({ ...r, canTrack: canTrack(publicUrl()), example: `${base}/r/…`, settings: config.posting.groups.map((jid) => ({ jid, name: groupName(jid), on: on.includes(jid) })) });
  });
  api.post('/clicks/settings', (req, res) => {
    const want = Array.isArray(req.body?.groups) ? req.body.groups.map(String) : [];
    config.clicks = { ...(config.clicks || {}), groups: config.posting.groups.filter((jid) => want.includes(jid)) };
    saveConfig();
    res.json({ ok: true, groups: config.clicks.groups });
  });

  // ---- Prévia do WhatsApp ------------------------------------------------------------------------
  const findAny = (id) => getQueue().find((q) => q.id === id) || getBlocked().find((q) => q.id === id) || getHistory().find((q) => q.id === id);
  api.get('/preview/:id', async (req, res) => {
    const o = findAny(req.params.id);
    if (!o) return res.status(404).json({ error: 'Oferta não encontrada' });
    await cachedGroups();
    const live = !!(getQueue().find((q) => q.id === o.id) || getBlocked().find((q) => q.id === o.id));
    const groups = config.posting.groups.map((jid) => ({ jid, name: groupName(jid), accepts: groupAccepts(jid, o.store), text: formatForGroup(o, jid) }));
    res.json({
      id: o.id,
      title: o.title,
      store: o.store,
      link: o.link,
      text: o.result && o.text && o.postedAt ? o.text : formatOffer(o),
      image: live && o.price ? `/api/card/${o.id}` : photo(o),
      photo: photo(o),
      card: !!config.message.card,
      imageMode: config.message.imageMode,
      groups,
      instagramCaption: captionFor(o),
    });
  });
  // prévia de um modelo de grupo com uma oferta de exemplo
  api.post('/preview/template', (req, res) => {
    const sample = { store: 'Mercado Livre', title: 'Air Fryer 4L Digital Inox com Timer', price: 279.9, oldPrice: 499.9, coupon: 'GABANNA10', installments: { count: 10, value: 27.99, noInterest: true }, link: 'https://meli.la/exemplo', templated: true };
    const g = req.body || {};
    const t = String(g.template || '').trim();
    const body = t ? renderTemplate(t, templateVars(sample), config.message?.blocks) : formatOffer(sample);
    res.json({ text: [g.header, body, g.footer].map((s) => String(s || '').trim()).filter(Boolean).join('\n\n') });
  });

  // ---- Grupos -----------------------------------------------------------------------------------
  api.get('/group-settings', async (req, res) => {
    const list = await cachedGroups(req.query.refresh === '1');
    res.json({
      whatsapp: wa.status,
      groups: list,
      posting: config.posting.groups,
      sources: config.clone.sourceGroups,
      control: config.remote?.group || null,
      settings: config.groupSettings || {},
      stores: TEMPLATE_STORES,
    });
  });
  api.post('/group-settings/:jid', (req, res) => {
    const jid = req.params.jid;
    if (!/@g\.us$/.test(jid)) return res.status(400).json({ error: 'Grupo inválido' });
    const b = req.body || {};
    const template = String(b.template || '').replace(/\r/g, '').trim();
    if (template && !template.includes('{link}')) return res.status(400).json({ error: 'O modelo do grupo precisa ter {link}' });
    const txt = (v) => String(v || '').replace(/\r/g, '').trim().slice(0, 500);
    config.groupSettings = config.groupSettings || {};
    config.groupSettings[jid] = {
      name: txt(b.name) || groupName(jid),
      template: template.slice(0, 2000),
      header: txt(b.header),
      footer: txt(b.footer),
      stores: (Array.isArray(b.stores) ? b.stores : []).filter((s) => TEMPLATE_STORES.includes(s)),
      paused: !!b.paused,
    };
    // horário do grupo: das X às Y (em branco = o dia todo)
    const hour = (v) => (v === '' || v == null ? null : Math.round(Number(v)));
    const [from, to] = [hour(b.fromHour), hour(b.toHour)];
    if (from !== null || to !== null) {
      if (from === null || to === null || !(from >= 0 && from <= 23) || !(to >= 0 && to <= 24)) return res.status(400).json({ error: 'Horário do grupo: preencha "das" (0 a 23) e "às" (0 a 24), ou deixe os dois em branco' });
      Object.assign(config.groupSettings[jid], { fromHour: from, toHour: to === 24 ? 0 : to });
    }
    saveConfig();
    res.json({ ok: true, settings: config.groupSettings[jid] });
  });
  // marca/desmarca um grupo como destino ou fonte
  api.post('/group-role/:jid', (req, res) => {
    const jid = req.params.jid;
    const role = req.body?.role; // 'post' | 'source' | 'none'
    if (!/@g\.us$/.test(jid) || !['post', 'source', 'none'].includes(role)) return res.status(400).json({ error: 'Pedido inválido' });
    if (jid === config.remote?.group && role !== 'none') return res.status(400).json({ error: 'Esse é o grupo de controle' });
    config.posting.groups = config.posting.groups.filter((g) => g !== jid);
    config.clone.sourceGroups = config.clone.sourceGroups.filter((g) => g !== jid);
    if (role === 'post') config.posting.groups.push(jid);
    if (role === 'source') config.clone.sourceGroups.push(jid);
    saveConfig();
    res.json({ ok: true, posting: config.posting.groups, sources: config.clone.sourceGroups });
  });

  // ---- Conexões -----------------------------------------------------------------------------------
  api.get('/connections', (req, res) => {
    res.json({ ...connectionsView(), redirectUris: { mercadolivre: redirectUri(req, 'mercadolivre'), instagram: redirectUri(req, 'instagram') }, publicUrl: publicUrl() || null });
  });
  api.post('/connections/mercadolivre/app', (req, res) => {
    try {
      setMlApp(req.body || {});
      res.json({ ok: true });
    } catch (err) {
      fail(res, err);
    }
  });
  api.delete('/connections/mercadolivre/oauth', (_req, res) => {
    disconnectMl();
    res.json({ ok: true });
  });
  api.post('/connections/mercadolivre/gerador', (req, res) => {
    try {
      res.json({ ok: true, gerador: saveGeradorCurl(req.body?.curl) });
    } catch (err) {
      fail(res, err);
    }
  });
  api.post('/connections/mercadolivre/settings', async (req, res) => {
    const tag = String(req.body?.accountTag ?? config.mercadolivre.accountTag ?? '').trim();
    if (tag && !/^[A-Za-z0-9_-]{2,60}$/.test(tag)) return res.status(400).json({ error: 'Etiqueta inválida' });
    config.mercadolivre.accountTag = tag;
    if (typeof req.body?.myLink === 'string') config.mercadolivre.myLink = req.body.myLink.trim();
    saveConfig();
    if (typeof req.body?.myLink === 'string') await learnMyParams();
    res.json({ ok: true, gerador: geradorStatus() });
  });
  api.post('/connections/magalu', (req, res) => {
    try {
      const store = setMagalu(req.body?.store);
      saveConfig();
      res.json({ ok: true, store });
    } catch (err) {
      fail(res, err);
    }
  });
  api.post('/connections/magalu/test', (req, res) => {
    try {
      const link = toMagaluLink(String(req.body?.url || ''));
      res.json(link ? { ok: true, link } : { error: 'Cole um link de produto da Magalu (com /p/ no endereço)' });
    } catch {
      res.json({ error: 'Link inválido' });
    }
  });
  api.post('/connections/instagram/app', (req, res) => {
    try {
      setInstagramApp(req.body || {});
      res.json({ ok: true, instagram: igStatus() });
    } catch (err) {
      fail(res, err);
    }
  });
  api.post('/connections/instagram/token', async (req, res) => {
    try {
      res.json({ ok: true, instagram: await setInstagramToken(req.body?.token) });
    } catch (err) {
      fail(res, err);
    }
  });
  api.post('/connections/instagram/settings', (req, res) => {
    const b = req.body || {};
    const caption = String(b.caption ?? config.instagram?.caption ?? '').replace(/\r/g, '').slice(0, 2200);
    const lim = b.dailyLimit === undefined || b.dailyLimit === '' ? dailyLimit() : Math.round(Number(b.dailyLimit));
    if (!Number.isFinite(lim) || lim < 0 || lim > 100) return res.status(400).json({ error: 'Limite diário: de 0 (sem limite) a 100 posts' });
    config.instagram = { ...(config.instagram || {}), auto: !!b.auto, mode: b.mode === 'story' ? 'story' : 'feed', caption, dailyLimit: lim };
    saveConfig();
    res.json({ ok: true, instagram: igStatus() });
  });
  api.delete('/connections/instagram', (_req, res) => {
    disconnectInstagram();
    res.json({ ok: true });
  });
  api.post('/instagram/publish/:id', async (req, res) => {
    const o = findAny(req.params.id);
    if (!o) return res.status(404).json({ error: 'Oferta não encontrada' });
    let card = null;
    try {
      const img = await offerImage(o, config.message.card);
      card = img.card;
      const staged = await stageInstagramImage(img.image);
      res.json({ ok: true, result: await publishToInstagram(o, staged, { mode: req.body?.mode, caption: req.body?.caption, by: 'painel' }) });
    } catch (err) {
      fail(res, err, 422);
    } finally {
      deleteCard(card);
    }
  });

  // Instagram: perfil, posts, o que a plataforma publicou e diagnóstico da conexão com a Meta
  api.get('/instagram', async (req, res) => {
    let profile = null;
    let error = null;
    try {
      profile = await igProfile({ fresh: req.query.fresh === '1' });
    } catch (err) {
      error = err.message;
    }
    res.json({ status: igStatus(), profile, error, posts: igPosts().slice(0, 100), quota: await igQuota({ fresh: req.query.fresh === '1' }).catch(() => null), redirectUri: redirectUri(req, 'instagram') });
  });
  api.get('/instagram/media', async (_req, res) => {
    try {
      res.json(await igMedia(24));
    } catch (err) {
      fail(res, err, 502);
    }
  });
  api.get('/instagram/diagnose', async (req, res) => res.json(await igDiagnose({ redirectUri: redirectUri(req, 'instagram') })));

  // ---- Webhooks -----------------------------------------------------------------------------------
  const base = (req) => publicUrl() || requestOrigin(req);
  api.get('/webhooks', (req, res) => res.json({ ...webhooksView(), baseUrl: base(req) }));
  const wrap = (fn) => async (req, res) => {
    try {
      res.json({ ok: true, item: await fn(req) });
    } catch (err) {
      fail(res, err);
    }
  };
  api.post('/webhooks/outgoing', wrap((req) => addOutgoing(req.body || {})));
  api.patch('/webhooks/outgoing/:id', wrap((req) => updateOutgoing(req.params.id, req.body || {})));
  api.delete('/webhooks/outgoing/:id', wrap((req) => removeOutgoing(req.params.id)));
  api.post('/webhooks/outgoing/:id/test', wrap((req) => testOutgoing(req.params.id)));
  api.post('/webhooks/incoming', wrap((req) => addIncoming(req.body || {})));
  api.patch('/webhooks/incoming/:id', wrap((req) => updateIncoming(req.params.id, req.body || {})));
  api.delete('/webhooks/incoming/:id', wrap((req) => removeIncoming(req.params.id)));

  // ---- Conta e configuração avançada -------------------------------------------------------------
  api.get('/account', (req, res) => res.json({ db: storeInfo, version: VERSION, publicUrl: publicUrl() || null, user: req.user || null, roles: ROLES }));
  api.post('/account/password', (req, res) => {
    try {
      setOwnPassword(req.user.name, req.body?.current, req.body?.next);
      res.json({ ok: true });
    } catch (err) {
      fail(res, err);
    }
  });
  // ---- Equipe: cada pessoa com e-mail, senha própria e papel (só o administrador) ----------------------
  api.get('/users', (_req, res) => res.json({ users: listUsers(), roles: ROLES }));
  api.post('/users', (req, res) => {
    try {
      res.json({ ok: true, user: addUser(req.body || {}) });
    } catch (err) {
      fail(res, err);
    }
  });
  api.patch('/users/:id', (req, res) => {
    try {
      res.json({ ok: true, user: updateUser(req.params.id, req.body || {}) });
    } catch (err) {
      fail(res, err);
    }
  });
  api.delete('/users/:id', (req, res) => {
    try {
      res.json({ ok: true, user: removeUser(req.params.id) });
    } catch (err) {
      fail(res, err);
    }
  });
  api.post('/settings/platform', (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 60);
    const url = String(req.body?.publicUrl || '').trim().replace(/\/+$/, '');
    if (url && !/^https?:\/\/[^\s/]+$/.test(url)) return res.status(400).json({ error: 'Endereço inválido. Ex.: https://promos.seudominio.com.br' });
    const links = {};
    try {
      for (const f of ['groupUrl', 'instagramUrl']) if (req.body?.[f] !== undefined) links[f] = siteLink(f, req.body[f]);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    config.platform = { ...(config.platform || {}), ...links, name: name || 'Gabanna Promos', publicUrl: url };
    saveConfig();
    res.json({ ok: true, platform: config.platform });
  });

  // ---- Avisos fora do painel (WhatsApp do dono e endereço de aviso: Discord, Telegram, Slack, ntfy) ----
  api.get('/settings/alerts', (_req, res) => res.json(alertsView()));
  api.post('/settings/alerts', (req, res) => {
    const b = req.body || {};
    const a = (config.alerts ||= {});
    a.enabled = b.enabled !== false && b.enabled !== 'false';
    if (b.to !== undefined) {
      const to = String(b.to).replace(/\D/g, '');
      if (to && (to.length < 10 || to.length > 15)) return res.status(400).json({ error: 'Número inválido. Ex.: 11 91234-5678' });
      a.to = to;
    }
    if (b.clearWebhook) a.webhookUrl = '';
    else if (b.webhookUrl) {
      let u;
      try {
        u = new URL(String(b.webhookUrl).trim());
      } catch {
        return res.status(400).json({ error: 'Endereço de aviso inválido' });
      }
      if (!/^https?:$/.test(u.protocol)) return res.status(400).json({ error: 'O endereço precisa começar com https://' });
      a.webhookUrl = u.toString();
    }
    const min = Math.round(Number(b.whatsappDownMinutes) || 5);
    if (min < 1 || min > 120) return res.status(400).json({ error: 'Avisar queda do WhatsApp: entre 1 e 120 minutos' });
    a.whatsappDownMinutes = min;
    saveConfig();
    res.json({ ok: true, ...alertsView() });
  });
  api.post('/alerts/test', async (_req, res) => {
    const r = await pushAlert('✅ Teste de aviso: se você está lendo isto, o endereço de aviso está certo.', { level: 'info' });
    res.status(r.ok ? 200 : 400).json(r.ok ? { ok: true } : { error: r.error });
  });

  // Editor avançado: a configuração inteira em JSON (segredos aparecem mascarados)
  const MASK = '••••••';
  const SECRETS = [['shopee', 'secret'], ['mercadolivre', 'clientSecret'], ['panel', 'password'], ['alerts', 'webhookUrl']];
  api.get('/config', (_req, res) => {
    const c = structuredClone(config);
    for (const [a, b] of SECRETS) if (c[a]?.[b]) c[a][b] = MASK;
    res.json({ config: c, defaults: DEFAULTS });
  });
  api.put('/config', (req, res) => {
    const next = req.body?.config;
    if (!next || typeof next !== 'object' || Array.isArray(next)) return res.status(400).json({ error: 'JSON inválido' });
    for (const [a, b] of SECRETS) if (next[a]?.[b] === MASK) next[a][b] = config[a]?.[b];
    if (!Array.isArray(next.posting?.groups) || !Array.isArray(next.clone?.sourceGroups)) return res.status(400).json({ error: 'posting.groups e clone.sourceGroups precisam ser listas' });
    replaceConfig(next);
    res.json({ ok: true });
  });

  // ---- Backup: baixar tudo / restaurar (levar do PC para a hospedagem) ---------------------------
  // O arquivo tem segredos (tokens, chaves de afiliado): quem baixa precisa guardar com cuidado.
  api.get('/backup', async (_req, res) => {
    try {
      const bundle = await dumpAll();
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      res.setHeader('content-disposition', `attachment; filename="gabanna-backup-${stamp}.json"`);
      res.setHeader('cache-control', 'no-store');
      res.json(bundle);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
  api.post('/backup/restore', async (req, res) => {
    const bundle = req.body?.backup;
    try {
      if (req.body?.check) return res.json({ ok: true, ...checkBackup(bundle), exportedAt: bundle.exportedAt });
      const summary = await restoreAll(bundle);
      await loadConfig(); // a configuração nova vale já; o resto (cupons vistos, radar, logins) vale ao reiniciar
      emit('backup.restore', `Backup restaurado: ${summary.offers} ofertas, ${summary.events} eventos`, summary);
      res.json({ ok: true, ...summary, needsRestart: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  // Termina com calma (grava tudo) — Render, Docker e pm2 sobem de novo sozinhos; no PC, rode npm start.
  api.post('/system/restart', (_req, res) => {
    res.json({ ok: true });
    setTimeout(() => process.emit('SIGTERM'), 400);
  });

  // Rodapé, card e forma de enviar a imagem (vale para todos os grupos)
  api.get('/settings/message', (_req, res) => res.json({ footer: config.message.footer || '', card: config.message.card !== false, imageMode: config.message.imageMode === 'photo' ? 'photo' : 'preview', titleMax: config.message.titleMax || 60 }));
  api.post('/settings/message', (req, res) => {
    const b = req.body || {};
    const titleMax = Math.round(Number(b.titleMax) || 60);
    if (titleMax < 20 || titleMax > 160) return res.status(400).json({ error: 'Tamanho do título: entre 20 e 160 letras' });
    Object.assign(config.message, { footer: String(b.footer || '').replace(/\r/g, '').slice(0, 500), card: !!b.card, imageMode: b.imageMode === 'photo' ? 'photo' : 'preview', titleMax });
    saveConfig();
    res.json({ ok: true });
  });

  api.get('/meta', (_req, res) => res.json({ events: EVENT_TYPES, stores: TEMPLATE_STORES, version: VERSION }));

  app.use('/api', api);

  // ---- OAuth: abre a tela da loja e volta para o painel ---------------------------------------------
  const start = (provider, urlFn) => (req, res) => {
    try {
      res.redirect(urlFn(redirectUri(req, provider), newState(provider)));
    } catch (err) {
      res.redirect(`/painel#/conexoes?erro=${encodeURIComponent(err.message)}`);
    }
  };
  const callback = (provider, fn) => async (req, res) => {
    const back = (q) => res.redirect(`/painel#/conexoes?${q}`);
    if (req.query.error) return back(`erro=${encodeURIComponent(String(req.query.error_description || req.query.error))}`);
    if (!consumeState(String(req.query.state || ''), provider)) return back(`erro=${encodeURIComponent('A conexão expirou. Tente de novo.')}`);
    try {
      await fn(String(req.query.code || ''), redirectUri(req, provider));
      saveConfig();
      back(`ok=${provider}`);
    } catch (err) {
      back(`erro=${encodeURIComponent(err.message)}`);
    }
  };
  app.get('/oauth/mercadolivre/start', adminPage, start('mercadolivre', mlAuthUrl));
  app.get('/oauth/mercadolivre/callback', adminPage, callback('mercadolivre', mlCallback));
  app.get('/oauth/instagram/start', adminPage, start('instagram', instagramAuthUrl));
  app.get('/oauth/instagram/callback', adminPage, callback('instagram', instagramCallback));
}
