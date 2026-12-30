import { api, post, del, html, icon, $, $$, act, toast, modal, confirmBox, formData, inT, ago, dateTime, storeChip, priceBlock, thumbStyle, ORIGIN, openPreview, emptyState, brl } from '../core.js';
import { refreshOverview, onActivity } from '../app.js';

/** Modal "Nova oferta": cola o link, busca os dados e coloca na fila (agora ou agendada). */
export function openAddOffer(onDone) {
  let imageData = null;
  const m = modal({
    title: 'Nova oferta',
    wide: true,
    body: html`
      <div class="grid g2" style="align-items:start">
        <div class="stack">
          <label class="f">Link do produto (Mercado Livre, Shopee, Amazon, Magalu ou outra loja)
            <div class="row" style="flex-wrap:nowrap"><input name="link" placeholder="https://..." autocomplete="off"><button class="btn" id="fetch" type="button">${icon('search')} Buscar dados</button></div></label>
          <div class="help">O link vira o seu link de afiliado automaticamente. Os campos abaixo são preenchidos pela página do produto; o que você digitar vale mais.</div>
          <label class="f">Título<input name="title" maxlength="160" placeholder="Ex.: Fone Bluetooth com cancelamento de ruído"></label>
          <div class="grid g3"><label class="f">Preço<input name="price" inputmode="decimal" placeholder="99,90"></label><label class="f">Preço antigo<input name="oldPrice" inputmode="decimal" placeholder="Ex.: 199,90"></label><label class="f">Cupom<input name="coupon" style="text-transform:uppercase" placeholder="Ex.: PROMO10"></label></div>
          <label class="f">Foto (endereço) ou envie um arquivo<div class="row" style="flex-wrap:nowrap"><input name="imageUrl" placeholder="https://..."><label class="btn" style="flex-shrink:0">${icon('image')} Arquivo<input type="file" accept="image/*" id="file" hidden></label></div></label>
          <label class="f">Agendar (opcional)<input type="datetime-local" name="when"></label>
          <div class="help">Agendada sai na hora marcada, mesmo fora do horário de postagem. Sem data, entra na fila agora.</div>
        </div>
        <div class="stack">
          <div class="eyebrow">Dados encontrados</div>
          <div id="found" class="card flat" style="min-height:220px;display:grid;place-items:center"><span class="muted small">Cole um link e clique em Buscar dados</span></div>
        </div>
      </div>`,
    foot: html`<button class="btn ghost" data-x2>Cancelar</button><button class="btn primary" id="add">${icon('plus')} Adicionar na fila</button>`,
  });
  const el = m.el;
  $('[data-x2]', el).onclick = m.close;
  $('#file', el).onchange = (e) => {
    const f = e.target.files[0];
    if (!f) return;
    if (f.size > 8e6) return toast('Foto grande demais (máx. 8 MB)', 'err');
    const r = new FileReader();
    r.onload = () => {
      imageData = r.result;
      $('#found', el).innerHTML = html`<img src="${imageData}" style="max-width:100%;max-height:260px;border-radius:10px">`;
    };
    r.readAsDataURL(f);
  };
  const fill = (name, v) => {
    const input = $(`[name=${name}]`, el);
    if (v != null && v !== '' && !input.value) input.value = typeof v === 'number' ? String(v).replace('.', ',') : v;
  };
  $('#fetch', el).onclick = (e) =>
    act(e.currentTarget, async () => {
      const link = $('[name=link]', el).value.trim();
      if (!/^https?:\/\//.test(link)) throw new Error('Cole um link começando com https://');
      const d = await post('/api/link-info', { link });
      fill('title', d.title);
      fill('price', d.price);
      fill('oldPrice', d.oldPrice);
      fill('imageUrl', d.image);
      $('#found', el).innerHTML = html`<div class="stack" style="width:100%">
        ${d.image ? html`<img src="${d.image}" style="width:100%;max-height:220px;object-fit:contain;background:#fff;border-radius:10px">` : ''}
        <div>${storeChip(d.store)}</div><b>${d.title || 'Sem título'}</b><div>${priceBlock(d)}</div>
        <div class="help mono" style="overflow-wrap:anywhere">Seu link: ${d.link}</div></div>`;
    });
  $('#add', el).onclick = (e) =>
    act(e.currentTarget, async () => {
      const f = formData(el);
      if (!/^https?:\/\//.test(f.link.trim())) throw new Error('Link inválido');
      const body = { link: f.link.trim(), title: f.title, price: f.price, oldPrice: f.oldPrice, coupon: f.coupon, imageUrl: f.imageUrl };
      if (imageData) body.imageData = imageData;
      if (f.when) {
        const t = new Date(f.when).getTime();
        if (!(t > Date.now())) throw new Error('A data agendada precisa ser no futuro');
        body.scheduledAt = t;
      }
      const r = await post('/api/queue', body);
      m.close();
      onDone?.();
      refreshOverview();
      return r;
    }, (r) => (r.offer?.scheduledAt ? 'Oferta agendada' : 'Oferta na fila'));
}

function openEdit(o, onDone) {
  const m = modal({
    title: 'Editar oferta',
    wide: true,
    body: html`<div class="grid g2" style="align-items:start"><div class="stack">
      <label class="f">Título<input name="title" value="${o.title}" maxlength="160" placeholder="Ex.: Fone Bluetooth com cancelamento de ruído"></label>
      <div class="grid g3"><label class="f">Preço<input name="price" value="${o.price ?? ''}" placeholder="Ex.: 129,90"></label><label class="f">Preço antigo<input name="oldPrice" value="${o.oldPrice ?? ''}" placeholder="Ex.: 199,90"></label><label class="f">Cupom<input name="coupon" value="${o.coupon || ''}" placeholder="Ex.: PROMO10"></label></div>
      <label class="f">Foto (endereço)<input name="imageUrl" value="${o.imageUrl || ''}" placeholder="https://… (endereço da foto)"></label>
    </div><div class="stack">
      <label class="f">Texto do post<textarea name="text" style="min-height:260px" placeholder="Texto que vai sair no grupo">${o.preview}</textarea></label>
      <div class="help">Mexeu no texto? Ele sai exatamente como está aqui (precisa continuar com o link).</div>
    </div></div>`,
    foot: html`<button class="btn ghost" data-x2>Cancelar</button><button class="btn primary" id="save">${icon('check')} Salvar</button>`,
  });
  $('[data-x2]', m.el).onclick = m.close;
  $('#save', m.el).onclick = (e) =>
    act(e.currentTarget, async () => {
      await api(`/api/queue/${o.id}`, { method: 'PATCH', body: formData(m.el) });
      m.close();
      onDone();
    }, 'Oferta atualizada');
}

export async function render(view, query) {
  let tab = query.get('aba') || 'fila';
  let page = 1;
  let data = null;
  let blocked = [];

  const queueRow = (o) => html`<div class="card offer" data-id="${o.id}" style="grid-template-columns:auto 72px 1fr;align-items:center">
    <span class="pos">${o.scheduledAt > Date.now() ? '⏱' : o.waitingLink ? '…' : `#${o.position}`}</span>
    <div class="ph" style="width:72px;height:72px;${thumbStyle(o.thumb)}">${o.thumb ? '' : icon('image')}</div>
    <div style="min-width:0">
      <div class="row" style="gap:8px;margin-bottom:4px">${storeChip(o.store)}<span class="badge">${o.origin}</span>
        ${o.pinnedAt ? html`<span class="badge accent">${icon('pin')} topo</span>` : ''}
        ${o.scheduledAt > Date.now() ? html`<span class="badge info">${icon('calendar')} ${dateTime(o.scheduledAt)}</span>` : ''}
        ${o.expiresAt ? html`<span class="badge ${o.expiresAt - Date.now() < 3600e3 ? 'bad' : ''}">vence ${inT(o.expiresAt)}</span>` : ''}
        <span class="faint small right">${ago(o.createdAt)}</span></div>
      <h4 class="ellipsis" style="display:block">${o.title}</h4>
      <div class="row" style="gap:10px;margin-top:4px">${priceBlock(o)}${o.coupon ? html`<span class="badge accent">🎟 ${o.coupon}</span>` : ''}
        <div class="row right" style="gap:4px">
          <button class="btn sm ghost" data-a="preview" title="Prévia">${icon('eye')}</button>
          <button class="btn sm ghost" data-a="edit" title="Editar">${icon('edit')}</button>
          <button class="btn sm ghost" data-a="pin" title="${o.pinnedAt ? 'Tirar do topo' : 'Mandar para o topo'}">${icon('pin')}</button>
          <button class="btn sm" data-a="now">${icon('send')} Postar agora</button>
          <button class="btn sm ghost" data-a="remove" title="Remover">${icon('trash')}</button>
        </div></div>
    </div></div>`;

  const blockedRow = (o) => html`<div class="card offer" data-id="${o.id}" style="grid-template-columns:72px 1fr">
    <div class="ph" style="width:72px;height:72px;${thumbStyle(o.thumb)}">${o.thumb ? '' : icon('image')}</div>
    <div style="min-width:0">
      <div class="row" style="gap:8px;margin-bottom:4px">${storeChip(o.store)}<span class="faint small right">${ago(o.createdAt)}</span></div>
      <h4 class="ellipsis" style="display:block">${o.title}</h4>
      <div class="alert warn" style="padding:7px 10px;margin-top:6px;font-size:12.5px">${icon('shield')}<div>${o.blockedReason}</div></div>
      <div class="offer-actions">${priceBlock(o)}<div class="row right" style="gap:4px">
        <button class="btn sm ghost" data-b="preview">${icon('eye')} Prévia</button>
        <button class="btn sm ok" data-b="release">${icon('send')} Postar mesmo assim</button>
        <button class="btn sm ghost" data-b="drop">${icon('trash')} Descartar</button></div></div>
    </div></div>`;

  const draw = () => {
    const pager = data && data.pages > 1 ? html`<div class="row" style="justify-content:center;margin-top:16px"><button class="btn sm" id="prev" ${page <= 1 ? 'disabled' : ''}>←</button><span class="mono small">${page} / ${data.pages}</span><button class="btn sm" id="next" ${page >= data.pages ? 'disabled' : ''}>→</button></div>` : '';
    view.innerHTML = html`
      <div class="topbar">
        <div><h1>Fila de envio</h1><div class="sub">A ordem em que as ofertas vão sair. A #1 é a próxima.</div></div>
        <div class="actions"><button class="btn" id="post-next">${icon('send')} Postar a próxima</button><button class="btn primary" id="new">${icon('plus')} Nova oferta</button></div>
      </div>
      <div class="tabs-line">
        <button class="${tab === 'fila' ? 'on' : ''}" data-tab="fila">${icon('queue')} Fila <span class="badge">${data?.total ?? '…'}</span></button>
        <button class="${tab === 'barradas' ? 'on' : ''}" data-tab="barradas">${icon('shield')} Barradas <span class="badge">${blocked.length}</span></button>
      </div>
      ${tab === 'fila'
        ? data.items.length
          ? html`<div class="list">${data.items.map(queueRow)}</div>${pager}`
          : emptyState('queue', 'Fila vazia', 'Ofertas copiadas dos grupos, da busca da Shopee, dos webhooks e as que você adiciona aparecem aqui.', String(html`<button class="btn primary" style="margin-top:14px" id="new2">${icon('plus')} Adicionar uma oferta</button>`))
        : blocked.length
          ? html`<div class="cards">${blocked.map(blockedRow)}</div>`
          : emptyState('shield', 'Nenhuma barrada', 'Ofertas que não passam nos filtros ou cujo link abre outro produto ficam aqui para você decidir.')}`;

    for (const b of $$('[data-tab]', view)) b.onclick = () => {
      tab = b.dataset.tab;
      draw();
    };
    const add = () => openAddOffer(load);
    $('#new', view).onclick = add;
    $('#new2', view) && ($('#new2', view).onclick = add);
    $('#prev', view) && ($('#prev', view).onclick = () => ((page -= 1), load()));
    $('#next', view) && ($('#next', view).onclick = () => ((page += 1), load()));
    $('#post-next', view).onclick = (e) =>
      act(e.currentTarget, async () => {
        const r = await post('/api/post-now');
        if (!r.ok) throw new Error(r.reason || 'Não postou');
        load();
        return r;
      }, (r) => `Enviado para ${r.sent} grupo(s)`);

    for (const el of $$('[data-id]', view)) {
      const id = el.dataset.id;
      const o = data?.items.find((x) => x.id === id);
      for (const b of $$('[data-a]', el)) b.onclick = async () => {
        const a = b.dataset.a;
        if (a === 'preview') return openPreview(id);
        if (a === 'edit') return openEdit(o, load);
        if (a === 'pin') return act(b, () => post(`/api/queue/${id}/pin`, { pinned: !o.pinnedAt }), o.pinnedAt ? 'Saiu do topo' : 'Vai ser a próxima').then(load);
        if (a === 'now')
          return act(b, async () => {
            const r = await post(`/api/queue/${id}/post-now`);
            if (!r.ok) throw new Error(r.reason || 'Não postou');
            load();
            return r;
          }, (r) => `Enviado para ${r.sent} grupo(s)`);
        if (a === 'remove' && (await confirmBox(`Remover "${o.title}" da fila?`, { ok: 'Remover', danger: true }))) act(b, () => del(`/api/queue/${id}`), 'Removida').then(load);
      };
      for (const b of $$('[data-b]', el)) b.onclick = () => {
        const a = b.dataset.b;
        if (a === 'preview') return openPreview(id);
        if (a === 'release') return act(b, () => post(`/api/blocked/${id}/release`), 'Liberada: vai ser a próxima').then(load);
        act(b, () => del(`/api/blocked/${id}`), 'Descartada').then(load);
      };
    }
  };

  async function load() {
    [data, blocked] = await Promise.all([api(`/api/queue?page=${page}&pageSize=20`), api('/api/blocked')]);
    draw();
    refreshOverview();
  }
  await load();
  if (query.get('nova')) openAddOffer(load);
  let t = null;
  const off = onActivity((e) => {
    if (!/^offer\./.test(e.type)) return;
    clearTimeout(t);
    t = setTimeout(load, 500);
  });
  return off;
}

export { brl };
