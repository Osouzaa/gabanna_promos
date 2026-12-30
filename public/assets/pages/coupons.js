// Cupons: monta um post de cupom (com o seu link) e manda para a fila, na hora ou agendado.
import { api, post, del, html, icon, $, $$, act, toast, confirmBox, formData, ago, storeChip, phone, emptyState } from '../core.js';
import { refreshOverview, liveReload } from '../app.js';

const STORES = ['Mercado Livre', 'Shopee', 'Amazon', 'Magalu'];

export async function render(view) {
  let imageData = null;
  let preview = null; // { text, link, warning } — some quando você muda o formulário
  let feed = null;
  let store = ''; // filtro de loja da lista

  view.innerHTML = html`
    <div class="topbar"><div><h1>Cupons</h1><div class="sub">Os cupons que chegam nos seus grupos e os do Pelando, num lugar só. É só escolher o que postar.</div></div>
      <button class="btn primary" id="refresh">${icon('refresh')} Buscar agora</button></div>
    <div class="card stack" id="auto"></div>
    <div class="card stack" id="list" style="margin-top:16px"><div class="row spread"><div class="seg" id="stores"></div><span class="muted small" id="when"></span></div><div id="feed" class="stack"><div class="skeleton" style="height:120px"></div></div></div>
    <details id="manual" style="margin-top:16px"><summary class="btn">${icon('plus')} Cupom que você achou por fora</summary>
    <div class="grid g2" style="align-items:start;margin-top:12px">
      <div class="card stack" id="form">
        <label class="f">Loja<select name="store">${STORES.map((s) => html`<option>${s}</option>`)}</select></label>
        <label class="f">Cupons (um por linha)<textarea name="coupons" rows="4" placeholder="CASA20 - R$ 20 OFF acima de R$ 99"></textarea></label>
        <label class="f">Título (opcional)<input name="title" maxlength="100" placeholder="CUPOM NOVO NO MERCADO LIVRE"></label>
        <label class="f">Link para resgatar (opcional)<input name="link" placeholder="https://..." autocomplete="off"></label>
        <label class="f">Observação (opcional)<input name="note" maxlength="500" placeholder="Só no app, vale uma vez por conta"></label>
        <div class="grid g2"><label class="f">Cupom vale até (opcional)<input type="datetime-local" name="until"></label><label class="f">Agendar (opcional)<input type="datetime-local" name="when"></label></div>
        <label class="f">Outra imagem (opcional; sem ela vai a imagem do cupom)<div class="row" style="flex-wrap:nowrap"><input name="imageUrl" placeholder="https://..."><label class="btn" style="flex-shrink:0">${icon('image')} Arquivo<input type="file" accept="image/*" id="file" hidden></label></div></label>
        <div class="help" id="file-name"></div>
        <button class="btn primary" id="preview" type="button">${icon('eye')} Ver prévia</button>
      </div>
      <div class="stack" id="out"></div>
    </div>
    <div class="card" style="margin-top:16px"><div class="eyebrow">Cupons vistos (grupos copiados e os que você postou)</div><div id="seen" class="stack" style="margin-top:10px"></div></div></details>`;

  const form = $('#form', view);
  const time = (v) => (v ? new Date(v).getTime() : undefined);
  const fields = () => {
    const { until, when, ...f } = formData(form);
    return { ...f, imageData: imageData || undefined, validUntil: time(until), scheduledAt: time(when) };
  };

  function drawOut() {
    const out = $('#out', view);
    if (!preview) {
      out.innerHTML = html`<div class="card">${emptyState('ticket', 'Sem prévia ainda', 'Preencha o cupom e clique em Ver prévia.')}</div>`;
      return;
    }
    const f = formData(form);
    out.innerHTML = html`
      ${preview.warning ? html`<div class="alert bad">${icon('alert')}<div>${preview.warning}</div></div>` : ''}
      <div id="phone"></div>
      <label class="f">Texto do post (pode editar)<textarea id="text" rows="12" placeholder="Texto que vai sair no grupo">${preview.text}</textarea></label>
      <div class="row">
        ${f.when ? html`<button class="btn primary" id="queue">${icon('plus')} Agendar</button>` : html`<button class="btn primary" id="now">${icon('send')} Postar agora</button>`}
      </div>
      <div class="help">Cupom não espera na fila: sai na hora, ou na data que você agendar.</div>`;
    const drawPhone = () => {
      $('#phone', out).innerHTML = phone({ text: $('#text', out).value, image: imageData || formData(form).imageUrl || preview.image || null, mode: 'photo', link: preview.link });
    };
    drawPhone();
    $('#text', out).oninput = drawPhone;

    const send = (btn, postNow) =>
      act(btn, async () => {
        if (preview.warning && !(await confirmBox(`${preview.warning} Enviar mesmo assim?`, { ok: 'Enviar' }))) return;
        const body = { ...fields(), text: $('#text', out).value, finalLink: preview.link, postNow };
        if (postNow && body.scheduledAt) throw new Error('Para postar agora, apague a data do agendamento');
        const r = await post('/api/coupon-post', body);
        if (r.sent && !r.sent.ok) toast(`Ficou na fila, mas não saiu agora: ${r.sent.reason}`, 'err');
        else toast(r.sent ? 'Cupom postado' : r.pending ? 'Cupom esperando aprovação' : body.scheduledAt ? 'Cupom agendado' : 'Cupom na fila');
        preview = null;
        imageData = null;
        for (const el of $$('[name]', form)) if (el.name !== 'store') el.value = '';
        $('#file-name', view).textContent = '';
        drawOut();
        loadSeen();
        refreshOverview();
      });
    const btn = $('#now, #queue', out);
    btn.onclick = () => send(btn, btn.id === 'now');
  }

  async function loadSeen() {
    const list = await api('/api/coupons').catch(() => []);
    const box = $('#seen', view);
    if (!box) return;
    box.innerHTML = list.length
      ? html`${list.slice(0, 60).map((c) => html`<div class="row spread">
          <div class="row">${storeChip(c.store)} <b class="mono">${c.code}</b> <span class="muted small ellipsis" style="max-width:320px">${c.title}</span> <span class="muted small">${ago(c.lastSeen)}</span></div>
          <div class="row"><button class="btn" data-use="${c.code}">Usar</button><button class="btn ghost icon" data-del="${c.code}" aria-label="Apagar">${icon('trash')}</button></div></div>`)}`
      : html`<span class="muted small">Nenhum cupom visto ainda.</span>`;
    for (const b of $$('[data-use]', box)) b.onclick = () => {
      const c = list.find((x) => x.code === b.dataset.use);
      if (STORES.includes(c.store)) $('[name=store]', form).value = c.store;
      const t = $('[name=coupons]', form);
      t.value = [t.value.trim(), c.code].filter(Boolean).join('\n');
      preview = null;
      drawOut();
      form.scrollIntoView({ behavior: 'smooth' });
    };
    for (const b of $$('[data-del]', box)) b.onclick = () =>
      act(b, async () => {
        await del(`/api/coupons/${encodeURIComponent(b.dataset.del)}`);
        await loadSeen();
      });
  }

  form.addEventListener('input', (e) => {
    if (e.target.id === 'file' || !preview) return;
    preview = null;
    drawOut();
  });
  $('#file', view).onchange = (e) => {
    const f = e.target.files[0];
    if (!f) return;
    if (f.size > 8e6) return toast('Foto grande demais (máx. 8 MB)', 'err');
    const r = new FileReader();
    r.onload = () => {
      imageData = r.result;
      $('#file-name', view).textContent = `Arquivo escolhido: ${f.name}`;
      if (preview) drawOut();
    };
    r.readAsDataURL(f);
  };
  $('#preview', view).onclick = (e) =>
    act(e.currentTarget, async () => {
      preview = await post('/api/coupon-post/preview', fields());
      drawOut();
    });

  // ---- Cupons automáticos ----
  function drawFeed() {
    if (!$('#feed', view)) return;
    const list = feed.items.filter((c) => !store || c.store === store);
    $('#stores', view).innerHTML = html`${['', ...STORES].map((s) => html`<button class="${s === store ? 'on' : ''}" data-store="${s}">${s || 'Todas'}</button>`)}`;
    $('#when', view).textContent = feed.lastRun ? `${list.length} cupons · atualizado ${ago(feed.lastRun)}` : 'ainda não buscou';
    $('#feed', view).innerHTML = html`${feed.blocked ? html`<div class="alert warn">${icon('info')}<div><b>Pelando fora do ar para este servidor.</b> O site recusa pedidos vindos da hospedagem. Os cupons dos seus grupos continuam chegando; o robô tenta o Pelando de novo a cada 6 horas.</div></div>` : feed.problem ? html`<div class="alert bad">${icon('alert')}<div>${feed.problem}</div></div>` : ''}
      ${list.slice(0, 80).map((c) => html`<div class="row spread" style="padding:10px 0;border-top:1px solid var(--line)">
        <div class="stack" style="gap:4px;flex:1;min-width:220px">
          <div class="row">${storeChip(c.store)} ${c.code ? html`<b class="mono">${c.code}</b>` : html`<span class="badge info">sem código: só link</span>`}
            ${c.origin === 'grupo' ? html`<span class="badge">${icon('users')} dos seus grupos</span><span class="muted small">${ago(c.seenAt)}</span>` : html`<span class="muted small">${c.temperature}°</span>`}${c.sent ? html`<span class="badge ok">já enviado</span>` : ''}${c.blocked ? html`<span class="badge bad">nas suas regras de bloqueio</span>` : ''}</div>
          <div class="small">${c.title}</div></div>
        <div class="row">${c.source ? html`<a class="btn ghost icon" href="${c.source}" target="_blank" rel="noopener" title="Ver no Pelando">${icon('ext')}</a>` : ''}
          <button class="btn ghost" data-act="edit" data-id="${c.id}">${icon('edit')} Editar</button>
          <button class="btn primary" data-act="now" data-id="${c.id}">${icon('send')} Postar agora</button></div></div>`)}
      ${list.length ? '' : html`${emptyState('ticket', 'Nenhum cupom ainda', 'Quando um dos seus grupos mandar um aviso de cupom do Mercado Livre, da Shopee ou da Magalu, ele aparece aqui na hora.')}`}`;
    for (const b of $$('[data-store]', view)) b.onclick = () => {
      store = b.dataset.store;
      drawFeed();
    };
    for (const b of $$('[data-act]', view)) b.onclick = () => act(b, () => useCoupon(b.dataset.id, b.dataset.act));
  }

  async function useCoupon(id, action) {
    if (action === 'edit') {
      const d = await post(`/api/coupon-feed/${id}/draft`);
      for (const [k, v] of Object.entries({ ...d.form, link: d.link })) $(`[name=${k}]`, form).value = v;
      preview = { text: d.text, link: d.link, warning: d.warning, image: d.image };
      $('#manual', view).open = true;
      drawOut();
      $('#manual', view).scrollIntoView({ behavior: 'smooth' });
      return;
    }
    const r = await post(`/api/coupon-feed/${id}/send`, { postNow: action === 'now' });
    if (r.warning) toast(r.warning, 'err');
    if (r.sent && !r.sent.ok) toast(`Ficou na fila, mas não saiu agora: ${r.sent.reason}`, 'err');
    else toast(r.sent ? 'Cupom postado' : 'Cupom na fila');
    await loadFeed();
    loadSeen();
    refreshOverview();
  }

  function drawAuto() {
    const c = feed.config;
    const box = $('#auto', view);
    box.innerHTML = html`
      <div class="row"><label class="switch"><input type="checkbox" name="autoPost" ${c.autoPost ? 'checked' : ''}><span class="tr"></span>Postar sozinho os cupons do Pelando</label>
        <span class="muted small">os dos seus grupos já saem sozinhos assim que chegam, na frente da fila</span></div>
      <div class="grid g3"><label class="f">Buscar a cada (min)<input name="everyMinutes" type="number" min="10" max="720" value="${c.everyMinutes}" placeholder="Ex.: 30"></label>
        <label class="f">Sozinho, no máximo por busca<input name="maxPerRun" type="number" min="1" max="10" value="${c.maxPerRun}" placeholder="Ex.: 2"></label>
        <label class="f">Só com pelo menos (graus no Pelando)<input name="minTemperature" type="number" min="0" value="${c.minTemperature}" placeholder="Ex.: 100"></label></div>`;
    for (const el of $$('input', box)) el.onchange = () =>
      act(null, async () => {
        feed = await post('/api/coupon-feed/config', formData(box));
        drawAuto();
        drawFeed();
      }, 'Salvo');
  }

  async function loadFeed() {
    feed = await api('/api/coupon-feed');
    drawFeed();
  }

  $('#refresh', view).onclick = (e) =>
    act(e.currentTarget, async () => {
      feed = await post('/api/coupon-feed/refresh');
      drawFeed();
      if (feed.problem && !feed.blocked) throw new Error(feed.problem);
    }, () => (feed.blocked ? 'O Pelando recusou o acesso. Os cupons dos seus grupos continuam chegando.' : 'Cupons atualizados'));

  drawOut();
  await loadFeed();
  drawAuto();
  loadSeen();
  // primeira vez: busca na hora
  if (!feed.lastRun) $('#refresh', view).click();
  return liveReload(async () => {
    await loadFeed();
    loadSeen();
  }, /^(offer|coupons)/);
}
