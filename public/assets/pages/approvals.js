import { api, post, html, icon, $, $$, act, toast, inT, ago, storeChip, priceBlock, thumbStyle, ORIGIN, openPreview, waFormat, raw, emptyState, confirmBox } from '../core.js';
import { refreshOverview, onActivity, liveReload } from '../app.js';

const MODES = [
  ['off', 'Desligada', 'Tudo vai direto para a fila'],
  ['auto', 'Automáticas', 'Grupos copiados, Shopee e webhooks esperam você'],
  ['all', 'Tudo', 'Até as que você adiciona no painel'],
];

export async function render(view) {
  let mode = (await refreshOverview())?.scheduler.approval || 'off';
  let items = [];
  let expanded = new Set();

  const card = (o) => {
    const exp = o.expiresAt ? o.expiresAt - Date.now() : null;
    return html`<div class="card offer" data-id="${o.id}" style="grid-template-columns:110px 1fr">
      <div class="ph" style="width:110px;height:110px;${thumbStyle(o.thumb)}">${o.thumb ? '' : icon('image')}</div>
      <div style="min-width:0">
        <div class="row" style="gap:8px;margin-bottom:6px">${storeChip(o.store)}<span class="badge">${ORIGIN[o.origin]}${o.webhook ? `: ${o.webhook}` : ''}</span>
          ${exp != null ? html`<span class="badge ${exp < 3600e3 ? 'bad' : 'warn'}" title="Depois disso o preço ou o cupom pode não valer">${icon('clock')} vence ${inT(o.expiresAt)}</span>` : ''}
          <span class="faint small right">${ago(o.createdAt)}</span></div>
        <h4>${o.title}</h4>
        <div class="row" style="margin-top:6px;gap:10px">${priceBlock(o)}${o.coupon ? html`<span class="badge accent">🎟 ${o.coupon}</span>` : ''}</div>
        ${o.checks?.length ? html`<div class="small" style="margin-top:8px;display:grid;gap:2px">${o.checks.slice(0, 4).map((c) => html`<span style="color:${c.ok ? 'var(--muted)' : 'var(--warn)'}">${c.ok ? '✓' : '!'} ${c.note}</span>`)}</div>` : ''}
        ${expanded.has(o.id) ? html`<div class="bubble" style="margin:12px 0 0;max-width:100%"><div class="tx">${raw(waFormat(o.preview))}</div></div>` : ''}
        <div class="offer-actions">
          <button class="btn sm ok" data-a="approve">${icon('check')} Aprovar</button>
          <button class="btn sm" data-a="top" title="Aprova e coloca no topo da fila">${icon('bolt')} Aprovar e enviar primeiro</button>
          <button class="btn sm ghost" data-a="text">${icon('msg')} ${expanded.has(o.id) ? 'Esconder' : 'Texto'}</button>
          <button class="btn sm ghost" data-a="preview">${icon('eye')} Prévia</button>
          <button class="btn sm bad right" data-a="reject">${icon('x')} Reprovar</button>
        </div>
      </div></div>`;
  };

  const draw = () => {
    view.innerHTML = html`
      <div class="topbar">
        <div><h1>Aprovação</h1><div class="sub">Decida o que vai para os grupos. Aprovadas entram na fila na ordem normal.</div></div>
        <div class="actions">
          ${items.length ? html`<button class="btn bad" id="rej-all">${icon('x')} Reprovar todas</button><button class="btn primary" id="ok-all">${icon('checks')} Aprovar todas (${items.length})</button>` : ''}
        </div>
      </div>
      <div class="card" style="margin-bottom:16px">
        <div class="row spread">
          <div><div class="eyebrow">Modo de aprovação</div><div class="small muted" style="margin-top:4px">${MODES.find((m) => m[0] === mode)[2]}</div></div>
          <div class="seg" role="radiogroup" aria-label="Modo de aprovação">${MODES.map(([id, label]) => html`<button class="${mode === id ? 'on' : ''}" data-mode="${id}" role="radio" aria-checked="${mode === id}">${label}</button>`)}</div>
        </div>
      </div>
      ${mode === 'off' && !items.length
        ? emptyState('checks', 'Aprovação desligada', 'As ofertas vão direto para a fila. Ligue o modo "Automáticas" para revisar o que chega dos grupos, da Shopee e dos webhooks antes de sair.')
        : items.length
          ? html`<div class="cards wide">${items.map(card)}</div>`
          : emptyState('check', 'Tudo revisado', 'Quando uma oferta chegar, ela aparece aqui na hora.')}`;

    for (const b of $$('[data-mode]', view)) b.onclick = () => act(b, () => post('/api/settings/approval', { mode: b.dataset.mode }), 'Modo de aprovação salvo').then((r) => r && ((mode = b.dataset.mode), load()));
    $('#ok-all', view) && ($('#ok-all', view).onclick = (e) => act(e.currentTarget, () => post('/api/approvals/bulk', { action: 'approve', ids: items.map((i) => i.id) }), (r) => `${r.done} aprovadas`).then(load));
    $('#rej-all', view) &&
      ($('#rej-all', view).onclick = async (e) => {
        if (await confirmBox(`Reprovar as ${items.length} ofertas?`, { ok: 'Reprovar todas', danger: true })) act(e.currentTarget, () => post('/api/approvals/bulk', { action: 'reject', ids: items.map((i) => i.id) }), (r) => `${r.done} reprovadas`).then(load);
      });
    for (const el of $$('[data-id]', view)) {
      const id = el.dataset.id;
      for (const b of $$('[data-a]', el)) {
        b.onclick = () => {
          const a = b.dataset.a;
          if (a === 'preview') return openPreview(id);
          if (a === 'text') {
            expanded.has(id) ? expanded.delete(id) : expanded.add(id);
            return draw();
          }
          const url = a === 'reject' ? `/api/approvals/${id}/reject` : `/api/approvals/${id}/approve`;
          act(b, () => post(url, { top: a === 'top' }), a === 'reject' ? 'Reprovada' : a === 'top' ? 'Aprovada: vai ser a próxima' : 'Aprovada').then((r) => {
            if (!r) return;
            items = items.filter((x) => x.id !== id);
            el.style.transition = 'opacity .2s, transform .2s';
            el.style.opacity = '0';
            el.style.transform = 'scale(.98)';
            setTimeout(draw, 200);
            refreshOverview();
          });
        };
      }
    }
  };

  async function load() {
    items = await api('/api/approvals');
    draw();
  }
  await load();
  const off = onActivity((e) => e.type === 'offer.pending' && toast('Nova oferta para aprovar'));
  const offLive = liveReload(load);
  const t = setInterval(draw, 60e3); // atualiza o "vence em"
  return () => {
    off();
    offLive();
    clearInterval(t);
  };
}
