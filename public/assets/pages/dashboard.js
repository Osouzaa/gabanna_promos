import { api, post, html, raw, icon, $, $$, act, num, brl, ago, clock, countdown, storeChip, priceBlock, thumbStyle, ORIGIN, openPreview } from '../core.js';
import { state, refreshOverview, onActivity, liveReload } from '../app.js';

export const EV_ICON = {
  'offer.posted': ['send', 'ok'], 'offer.pending': ['clock', 'accent'], 'offer.queued': ['queue', ''], 'offer.approved': ['check', 'ok'],
  'offer.rejected': ['x', ''], 'offer.blocked': ['shield', 'warn'], 'offer.failed': ['alert', 'error'], 'offer.expired': ['clock', 'warn'],
  'instagram.posted': ['ig', 'ok'], 'instagram.failed': ['ig', 'error'], 'whatsapp.connected': ['wa', 'ok'], 'whatsapp.disconnected': ['wa', 'error'],
  'connection.changed': ['plug', 'accent'], 'radar.run': ['radar', 'accent'],
  'audit.change': ['edit', ''], 'audit.login': ['key', ''],
};
export const eventRow = (e, fresh = false) => {
  const [ic, cls] = EV_ICON[e.type] || ['pulse', e.level === 'error' ? 'error' : e.level === 'warn' ? 'warn' : ''];
  return html`<div class="ev ${cls} ${fresh ? 'new' : ''}"><span class="ico">${icon(ic)}</span><div>${e.message}</div><time title="${new Date(e.at).toLocaleString('pt-BR')}">${clock(e.at)}</time></div>`;
};

const greet = () => {
  const h = new Date().getHours();
  return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
};

/** Barras verticais de uma série (posts por dia), com dica ao passar o mouse. */
function dayChart(perDay) {
  const W = 640, H = 200, padL = 28, padB = 24, padT = 14;
  const max = Math.max(4, ...perDay.map((d) => d.posts));
  const step = Math.ceil(max / 4);
  const top = step * 4;
  const bw = (W - padL) / perDay.length;
  const y = (v) => padT + (H - padT - padB) * (1 - v / top);
  const grid = [0, 1, 2, 3, 4].map((i) => html`<line class="grid-l" x1="${padL}" x2="${W}" y1="${y(i * step)}" y2="${y(i * step)}"/><text class="axis" x="${padL - 6}" y="${y(i * step) + 3.5}" text-anchor="end">${i * step}</text>`);
  const today = perDay.length - 1;
  const bars = perDay.map((d, i) => {
    const x = padL + i * bw + bw * 0.22;
    const w = bw * 0.56;
    const h = Math.max(0, y(0) - y(d.posts));
    const r = Math.min(4, w / 2, h);
    const yy = y(d.posts);
    // cantos arredondados só em cima (base fica presa no eixo)
    const path = h > 0 ? `M${x},${y(0)} V${yy + r} Q${x},${yy} ${x + r},${yy} H${x + w - r} Q${x + w},${yy} ${x + w},${yy + r} V${y(0)} Z` : '';
    const [, m, dd] = d.day.split('-');
    const label = i % 2 === today % 2 ? html`<text class="axis" x="${x + w / 2}" y="${H - 6}" text-anchor="middle">${i === today ? 'hoje' : `${dd}/${m}`}</text>` : '';
    return html`<g data-i="${i}"><rect class="hit" x="${padL + i * bw}" y="${padT}" width="${bw}" height="${H - padT - padB}"/>${path ? html`<path class="mark ${i === today ? '' : 'dim'}" d="${path}"/>` : ''}${label}</g>`;
  });
  const peak = perDay.reduce((b, d, i) => (d.posts > perDay[b].posts ? i : b), 0);
  const pk = perDay[peak];
  const peakLbl = pk.posts ? html`<text class="lbl" x="${padL + peak * bw + bw / 2}" y="${y(pk.posts) - 6}" text-anchor="middle">${pk.posts}</text>` : '';
  return html`<div class="chart" id="day-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Posts por dia nos últimos ${perDay.length} dias">${grid}${bars}${peakLbl}</svg><div class="tip" hidden></div></div>`;
}

function wireDayChart(root, perDay) {
  const box = $('#day-chart', root);
  const tip = $('.tip', box);
  for (const g of $$('g[data-i]', box)) {
    g.addEventListener('mouseenter', () => {
      const d = perDay[Number(g.dataset.i)];
      const r = g.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      tip.hidden = false;
      tip.style.left = `${r.left - b.left + r.width / 2}px`;
      tip.style.top = `${r.top - b.top + 20}px`;
      const [yy, m, dd] = d.day.split('-');
      tip.innerHTML = html`<div class="faint small">${dd}/${m}/${yy}</div><b>${d.posts}</b> postadas${d.failed ? html` · <span style="color:var(--bad)">${d.failed} falhas</span>` : ''}${d.blocked ? html` · ${d.blocked} barradas` : ''}`;
      g.querySelector('.mark')?.classList.add('hl');
    });
    g.addEventListener('mouseleave', () => {
      tip.hidden = true;
      g.querySelector('.mark')?.classList.remove('hl');
    });
  }
}

const hourStrip = (byHour) => {
  const max = Math.max(1, ...byHour);
  return html`<div class="hours" role="img" aria-label="Posts por hora do dia">${byHour.map((n, h) => html`<i title="${h}h: ${n} post(s)" style="opacity:${n ? 0.18 + 0.82 * (n / max) : 0.06}"></i>`)}</div>
    <div class="hours-ax">${byHour.map((_, h) => html`<span>${h % 3 === 0 ? `${h}h` : ''}</span>`)}</div>`;
};

const storeBars = (rows) => {
  if (!rows.length) return html`<div class="muted small">Nenhum post no período.</div>`;
  const max = Math.max(...rows.map((r) => r.n));
  return html`<div class="hbars">${rows.slice(0, 6).map((r) => html`<div class="hbar"><div class="ellipsis">${storeChip(r.name)}</div><div class="t"><i style="width:${(r.n / max) * 100}%"></i></div><div class="n">${num(r.n)}</div></div>`)}</div>`;
};

const CONN_LABEL = { whatsapp: 'WhatsApp', mercadolivre: 'Mercado Livre', shopee: 'Shopee', amazon: 'Amazon', magalu: 'Magalu', instagram: 'Instagram' };
const HEALTH = { ok: ['ok', 'Conectado'], warn: ['warn', 'Atenção'], off: ['', 'Desligado'] };

export async function render(view) {
  let shown = null;
  const load = async () => paint(view, (shown = (await refreshOverview()) || state.overview), load);
  await load();
  const tick = setInterval(() => {
    const cd = $('#cd', view);
    if (cd && shown.scheduler.nextPostAt && shown.kpis.ready) cd.textContent = countdown(shown.scheduler.nextPostAt);
  }, 1000);
  const off = onActivity((e) => {
    const feed = $('#feed', view);
    if (!feed) return;
    feed.insertAdjacentHTML('afterbegin', String(eventRow(e, true)));
    while (feed.children.length > 60) feed.lastElementChild.remove();
  });
  const offLive = liveReload(async () => {
    const top = $('#feed', view)?.scrollTop || 0;
    await load();
    $('#feed', view).scrollTop = top;
  }, /./);
  return () => {
    clearInterval(tick);
    off();
    offLive();
  };
}

function paint(view, o, reload) {
  const k = o.kpis;
  const s = o.scheduler;
  const r = o.report;
  const pct = Math.min(100, Math.round((k.postedToday / Math.max(1, k.maxPerDay)) * 100));
  const inWindow = (() => {
    const h = new Date().getHours();
    return h >= s.window[0] && h < s.window[1];
  })();
  const robot = s.paused ? ['warn', 'Pausado', 'postagem automática desligada'] : !inWindow ? ['warn', 'Fora do horário', `posta das ${s.window[0]}h às ${s.window[1]}h`] : o.whatsapp.status !== 'conectado' ? ['bad', 'Parado', 'WhatsApp desconectado'] : ['ok', 'Ativo', s.instant ? 'recebe e já envia' : `a cada ~${Math.round(s.intervalMinutes)} min`];

  view.innerHTML = html`
    <div class="topbar">
      <div><h1>${greet()} 👋</h1><div class="sub">${new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })} · ${o.platform.name}</div></div>
      <div class="actions">
        <button class="btn" id="pause">${icon(s.paused ? 'play' : 'pause')} ${s.paused ? 'Retomar postagem' : 'Pausar'}</button>
        <button class="btn" id="post-now">${icon('send')} Postar a próxima</button>
        <a class="btn primary" href="#/fila?nova=1">${icon('plus')} Nova oferta</a>
      </div>
    </div>

    <div class="strip">
      <div><span class="dot ${robot[0]}"></span><div><div class="eyebrow">Robô</div><b>${robot[1]}</b><span class="small muted">${robot[2]}</span></div></div>
      <div>${icon('clock')}<div><div class="eyebrow">Próximo envio</div><span class="countdown" id="cd">${s.nextPostAt && k.ready ? countdown(s.nextPostAt) : '—'}</span> <span class="small muted">${!k.ready ? 'fila vazia' : o.whatsapp.status !== 'conectado' ? 'WhatsApp desconectado' : s.paused ? 'pausado' : s.nextPostAt ? '' : 'fora do horário'}</span></div></div>
      <div><span class="dot ${o.whatsapp.status === 'conectado' ? 'ok' : 'bad'}"></span><div class="ellipsis"><div class="eyebrow">WhatsApp</div><b>${o.whatsapp.status}</b><span class="small muted"> ${k.groups} grupos · ${k.sources} fontes</span></div></div>
      <div>${icon('db')}<div><div class="eyebrow">Banco de dados</div><b>${o.platform.db === 'postgres' ? 'PostgreSQL' : 'SQLite local'}</b><span class="small muted"> ${o.platform.dbFailures ? `${o.platform.dbFailures} falhas` : 'sincronizado'}</span></div></div>
    </div>

    ${o.whatsapp.status !== 'conectado' ? html`<div class="alert warn" style="margin-bottom:16px">${icon('alert')}<div><b>WhatsApp não está conectado.</b> Nada é postado nem copiado até conectar. <a href="#/conexoes">Abrir Conexões →</a></div></div>` : ''}

    <div class="grid g4" style="margin-bottom:16px">
      <div class="card kpi"><span class="ic">${icon('send')}</span><div class="eyebrow">Postados hoje</div><div class="v">${k.postedToday}<small>/ ${k.maxPerDay}</small></div><div class="bar"><i style="width:${pct}%"></i></div><div class="s">${pct}% do limite diário</div></div>
      <a class="card kpi cta" href="#/aprovacao" style="color:inherit;text-decoration:none"><span class="ic">${icon('checks')}</span><div class="eyebrow">Aguardando aprovação</div><div class="v">${k.pending}</div><div class="s">${s.approval === 'off' ? 'aprovação desligada' : k.pending ? 'revise antes que vençam →' : 'tudo revisado'}</div></a>
      <a class="card kpi cta" href="#/fila" style="color:inherit;text-decoration:none"><span class="ic">${icon('queue')}</span><div class="eyebrow">Na fila</div><div class="v">${k.ready}</div><div class="s">${k.scheduled ? `${k.scheduled} agendada(s) · ` : ''}${k.expiredToday} venceram hoje</div></a>
      <a class="card kpi cta" href="#/fila?aba=barradas" style="color:inherit;text-decoration:none"><span class="ic">${icon('shield')}</span><div class="eyebrow">Barradas</div><div class="v">${k.blocked}</div><div class="s">filtros e produtos que não conferem</div></a>
    </div>

    <div class="grid g-main">
      <div class="stack" style="gap:16px">
        <div class="card">
          <div class="card-h"><div><h3>Posts por dia</h3><div class="hint">últimos ${r.days} dias · ${num(r.totals.posts)} postados · média ${String(r.totals.avgPerActiveDay).replace('.', ',')}/dia</div></div>
            <div class="row small muted">${r.totals.avgDiscount ? html`<span class="badge ok">−${r.totals.avgDiscount}% desconto médio</span>` : ''}${r.totals.withCoupon ? html`<span class="badge">${r.totals.withCoupon} com cupom</span>` : ''}</div></div>
          ${dayChart(r.perDay)}
        </div>
        <div class="grid g2">
          <div class="card"><div class="card-h"><h3>Lojas</h3><span class="hint">posts no período</span></div>${storeBars(r.byStore)}</div>
          <div class="card"><div class="card-h"><h3>Horários</h3><span class="hint">${r.totals.bestHour != null ? `pico às ${r.totals.bestHour}h` : 'sem dados'}</span></div>${hourStrip(r.byHour)}
            <div class="hint" style="margin-top:14px">Origem: ${r.bySource.slice(0, 3).map((x) => `${x.name} (${x.n})`).join(' · ') || '—'}</div></div>
        </div>
        <div class="card">
          <div class="card-h"><h3>Próximos a sair</h3><a href="#/fila" class="small">Ver fila completa →</a></div>
          ${o.upNext.length ? html`<div class="list">${o.upNext.map((x, i) => html`
            <div class="row" style="flex-wrap:nowrap;gap:12px">
              <span class="pos">#${i + 1}</span>
              <div class="offer" style="padding:0;grid-template-columns:44px 1fr;gap:10px;flex:1;min-width:0"><div class="ph" style="width:44px;height:44px;border-radius:9px;${thumbStyle(x.thumb)}">${x.thumb ? '' : icon('image')}</div>
              <div style="min-width:0"><div class="ellipsis" style="font-weight:600">${x.title}</div><div class="row small" style="gap:8px">${storeChip(x.store)} ${priceBlock(x)} <span class="faint">· ${ORIGIN[x.origin]}</span></div></div></div>
              <button class="btn sm ghost" data-prev="${x.id}">${icon('eye')}</button>
            </div>`)}</div>` : html`<div class="muted small">Fila vazia: as ofertas aparecem aqui quando chegam dos grupos, da Shopee ou dos webhooks.</div>`}
        </div>
      </div>

      <div class="stack" style="gap:16px">
        <div class="card">
          <div class="card-h"><h3>Atividade</h3><span class="live"><i class="dot ok"></i> AO VIVO</span></div>
          <div class="feed" id="feed">${o.events.length ? o.events.map((e) => eventRow(e)) : html`<div class="muted small">Sem atividade ainda.</div>`}</div>
          <a href="#/atividade" class="small" style="display:block;margin-top:10px">Histórico completo →</a>
        </div>
        <div class="card">
          <div class="card-h"><h3>Conexões</h3><a href="#/conexoes" class="small">Gerenciar →</a></div>
          <div class="grid g2" style="gap:8px">${Object.entries(o.connections).map(([key, h]) => html`
            <a href="#/conexoes" class="row" style="gap:9px;padding:9px 10px;border:1px solid var(--line);border-radius:10px;color:inherit;text-decoration:none;flex-wrap:nowrap">
              <span class="dot ${HEALTH[h][0]}"></span><span class="ellipsis small" style="font-weight:600">${CONN_LABEL[key]}</span><span class="faint small right nowrap">${HEALTH[h][1]}</span></a>`)}</div>
        </div>
      </div>
    </div>`;

  wireDayChart(view, r.perDay);
  for (const b of $$('[data-prev]', view)) b.onclick = () => openPreview(b.dataset.prev);
  $('#pause', view).onclick = (e) => act(e.currentTarget, () => post('/api/posting/paused', { paused: !s.paused }), s.paused ? 'Postagem retomada' : 'Postagem pausada').then(reload);
  $('#post-now', view).onclick = (e) =>
    act(e.currentTarget, async () => {
      const r2 = await post('/api/post-now');
      if (!r2.ok) throw new Error(r2.reason || 'Não postou');
      return r2;
    }, (r2) => `Enviado para ${r2.sent} grupo(s)`);
}

export { ago, brl, raw };
