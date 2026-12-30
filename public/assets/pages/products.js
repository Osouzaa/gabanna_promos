import { api, post, html, icon, $, $$, act, modal, num, dateTime, storeChip, priceBlock, statusBadge, STATUS, ORIGIN, openPreview, emptyState, waFormat, raw, brl } from '../core.js';
import { eventRow } from './dashboard.js';

const FIELD = { title: 'Título', text: 'Texto', price: 'Preço', oldPrice: 'Preço antigo', coupon: 'Cupom', imageUrl: 'Foto (endereço)', foto: 'Foto' };
const fmtVal = (k, v) => (v == null || v === '' ? '—' : k === 'price' || k === 'oldPrice' ? brl(v) : String(v).length > 140 ? `${String(v).slice(0, 140)}…` : String(v));

/** Rastro: de onde veio, o que foi conferido, o que mudou e como saiu em cada grupo. */
function trace(t) {
  const src = t.source ? { radar: `Radar · ${t.source.name}`, webhook: `Webhook · ${t.source.name}`, grupo: `Copiada do grupo ${t.source.name}` }[t.source.kind] : ORIGIN[t.origin] || t.origin;
  return html`<div class="stack" style="gap:14px">
    <dl class="kv"><dt>Origem</dt><dd>${src}${t.source?.url ? html` · <a href="${t.source.url}" target="_blank" rel="noopener">ver no site</a>` : ''}</dd>${t.approval ? html`<dt>Aprovação</dt><dd>${{ pending: 'aguardando', approved: 'aprovada' }[t.approval] || t.approval}</dd>` : ''}</dl>
    ${t.originalText ? html`<details><summary class="small" style="cursor:pointer">Mensagem original (como chegou)</summary><pre class="small" style="white-space:pre-wrap;font-family:var(--font);background:var(--surface-2);padding:10px;border-radius:10px;margin:6px 0 0">${t.originalText}</pre></details>` : ''}
    ${t.checks.length ? html`<div><div class="eyebrow" style="margin-bottom:6px">Verificações</div><div class="list">${t.checks.map((c) => html`<div class="ev ${c.ok ? 'ok' : 'warn'}"><span class="ico">${icon(c.ok ? 'check' : 'alert')}</span><div>${c.note}</div><span></span></div>`)}</div></div>` : ''}
    ${t.revisions.length ? html`<div><div class="eyebrow" style="margin-bottom:6px">Alterações feitas por você</div><div class="list">${t.revisions.map((r) => html`<div class="ev"><span class="ico">${icon('edit')}</span><div>${r.changes.map((c) => html`<div><b>${FIELD[c.field] || c.field}:</b> <s class="faint">${fmtVal(c.field, c.from)}</s> → ${fmtVal(c.field, c.to)}</div>`)}</div><time>${dateTime(r.at)}</time></div>`)}</div></div>` : ''}
    ${t.sent.length ? html`<div><div class="eyebrow" style="margin-bottom:6px">Como saiu em cada grupo</div><div class="stack" style="gap:6px">${t.sent.map((g) => html`<details><summary style="cursor:pointer">${icon('wa')} ${g.name}</summary>${g.text ? html`<div class="bubble" style="max-width:100%;margin:6px 0 0"><div class="tx">${raw(waFormat(g.text))}</div></div>` : ''}</details>`)}</div></div>` : ''}
    ${t.events.length ? html`<div><div class="eyebrow" style="margin-bottom:6px">Linha do tempo</div><div class="feed" style="max-height:none">${t.events.map((e) => eventRow(e))}</div></div>` : ''}
  </div>`;
}

const STORES = ['Mercado Livre', 'Shopee', 'Amazon', 'Magalu'];
const STATUS_TABS = [
  ['', 'Todos'], ['posted', 'Postados'], ['queued', 'Na fila'], ['pending', 'Aguardando'], ['blocked', 'Barrados'], ['rejected', 'Reprovados'], ['expired', 'Vencidos'], ['failed', 'Falharam'],
];

function detail(o) {
  const m = modal({
    title: 'Produto',
    wide: true,
    body: html`<div class="grid g2" style="align-items:start">
      <div class="stack">
        <div style="aspect-ratio:1;border-radius:14px;background:#fff center/contain no-repeat;${o.thumb ? `background-image:url('${o.thumb}')` : ''};border:1px solid var(--line)"></div>
      </div>
      <div class="stack">
        <div class="row">${storeChip(o.store)} ${statusBadge(o.status)} <span class="badge">${ORIGIN[o.origin] || o.origin}</span></div>
        <h3 style="font-size:18px;line-height:1.35">${o.title}</h3>
        <div>${priceBlock(o)} ${o.coupon ? html`<span class="badge accent">🎟 ${o.coupon}</span>` : ''}</div>
        <dl class="kv">
          <dt>Entrou</dt><dd>${dateTime(o.createdAt)}</dd>
          ${o.postedAt ? html`<dt>${o.status === 'rejected' ? 'Reprovado' : 'Postado'}</dt><dd>${dateTime(o.postedAt)}</dd>` : ''}
          ${o.sentTo?.length ? html`<dt>Grupos</dt><dd>${o.sentTo.length}</dd>` : ''}
          ${o.blockedReason ? html`<dt>Motivo</dt><dd>${o.blockedReason}</dd>` : ''}
          ${o.rejectReason ? html`<dt>Motivo</dt><dd>${o.rejectReason}</dd>` : ''}
          ${o.linkType ? html`<dt>Link</dt><dd>${o.linkType === 'meli' ? 'oficial (meli.la)' : 'padrão'}</dd>` : ''}
          <dt>Seu link</dt><dd><a href="${o.link}" target="_blank" rel="noopener">${o.link}</a></dd>
          ${o.sourceUrl ? html`<dt>Link original</dt><dd class="faint">${o.sourceUrl}</dd>` : ''}
        </dl>
        ${o.text ? html`<div class="eyebrow">Texto enviado</div><div class="bubble" style="max-width:100%;margin:0"><div class="tx">${raw(waFormat(o.text))}</div></div>` : ''}
        <div class="card" style="padding:14px" id="trace"><div class="eyebrow">Como esta oferta foi feita</div><div class="muted small" style="margin-top:6px">Carregando…</div></div>
        <div class="row">
          <button class="btn" id="pv">${icon('eye')} Prévia nos grupos</button>
          <button class="btn" id="ig">${icon('ig')} Publicar no Instagram</button>
        </div>
      </div></div>`,
  });
  $('#pv', m.el).onclick = () => openPreview(o.id);
  api(`/api/products/${o.id}/trace`)
    .then((t) => ($('#trace', m.el).innerHTML = String(html`<div class="eyebrow" style="margin-bottom:10px">Como esta oferta foi feita</div>${trace(t)}`)))
    .catch(() => ($('#trace', m.el).innerHTML = '<div class="muted small">Sem rastro para esta oferta.</div>'));
  $('#ig', m.el).onclick = (e) => act(e.currentTarget, () => post(`/api/instagram/publish/${o.id}`), 'Publicado no Instagram');
}

export async function render(view) {
  const f = { q: '', status: '', store: '', page: 1 };
  let data = null;

  const draw = () => {
    const facets = data.facets.status;
    const total = Object.values(facets).reduce((a, b) => a + b, 0);
    view.innerHTML = html`
      <div class="topbar">
        <div><h1>Produtos</h1><div class="sub">Tudo o que passou pela plataforma, guardado no banco de dados: ${num(total)} ofertas.</div></div>
      </div>
      <div class="card" style="margin-bottom:16px;display:grid;gap:12px">
        <div class="row" style="flex-wrap:nowrap"><div style="position:relative;flex:1">${icon('search', 'sicon')}<input id="q" placeholder="Buscar pelo nome do produto..." value="${f.q}" style="padding-left:36px"></div>
          <select id="store" style="width:190px"><option value="">Todas as lojas</option>${STORES.map((s) => html`<option ${f.store === s ? 'selected' : ''}>${s}</option>`)}</select></div>
        <div class="chips">${STATUS_TABS.map(([id, label]) => html`<button class="chip ${f.status === id ? 'on' : ''}" data-st="${id}">${label}<span class="n">${id ? facets[id] || 0 : total}</span></button>`)}</div>
      </div>
      ${data.items.length
        ? html`<div class="pgrid">${data.items.map((o) => html`<div class="card prod" data-id="${o.id}" tabindex="0" role="button" aria-label="${o.title}">
            <div class="img ${o.thumb ? '' : 'none'}" style="${o.thumb ? `background-image:url('${String(o.thumb).replace(/'/g, '%27')}')` : ''}">${o.thumb ? '' : icon('image')}${statusBadge(o.status)}</div>
            <div class="b">${storeChip(o.store)}<h4>${o.title}</h4><div>${priceBlock(o)}</div><div class="faint small">${dateTime(o.postedAt || o.createdAt)}</div></div></div>`)}</div>
          ${data.pages > 1 ? html`<div class="row" style="justify-content:center;margin-top:18px"><button class="btn sm" id="prev" ${f.page <= 1 ? 'disabled' : ''}>←</button><span class="mono small">${f.page} / ${data.pages}</span><button class="btn sm" id="next" ${f.page >= data.pages ? 'disabled' : ''}>→</button></div>` : ''}`
        : emptyState('box', 'Nada encontrado', f.q || f.status || f.store ? 'Tente outro filtro.' : 'Os produtos aparecem aqui conforme as ofertas chegam.')}`;
    const sicon = $('.sicon', view);
    if (sicon) Object.assign(sicon.style, { position: 'absolute', left: '11px', top: '10px', width: '17px', height: '17px', color: 'var(--faint)' });
    let t = null;
    $('#q', view).oninput = (e) => {
      clearTimeout(t);
      t = setTimeout(() => {
        f.q = e.target.value;
        f.page = 1;
        load(true);
      }, 300);
    };
    $('#store', view).onchange = (e) => ((f.store = e.target.value), (f.page = 1), load());
    for (const b of $$('[data-st]', view)) b.onclick = () => ((f.status = b.dataset.st), (f.page = 1), load());
    $('#prev', view) && ($('#prev', view).onclick = () => ((f.page -= 1), load()));
    $('#next', view) && ($('#next', view).onclick = () => ((f.page += 1), load()));
    for (const c of $$('[data-id]', view)) {
      const open = () => detail(data.items.find((x) => x.id === c.dataset.id));
      c.onclick = open;
      c.onkeydown = (e) => e.key === 'Enter' && open();
    }
  };

  async function load(keepFocus = false) {
    const q = new URLSearchParams({ q: f.q, status: f.status, store: f.store, page: f.page, pageSize: 24 });
    data = await api(`/api/products?${q}`);
    draw();
    if (keepFocus) {
      const i = $('#q', view);
      i.focus();
      i.setSelectionRange(i.value.length, i.value.length);
    }
  }
  await load();
}

export { STATUS };
