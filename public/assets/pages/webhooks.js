import { api, post, del, html, icon, $, $$, act, modal, formData, copy, confirmBox, ago, emptyState } from '../core.js';

const APPROVAL = { inherit: 'Segue a regra de aprovação', skip: 'Entra direto na fila', require: 'Sempre pede aprovação' };

function curlFor(url) {
  return `curl -X POST '${url}' \\
  -H 'content-type: application/json' \\
  -d '{
    "link": "https://www.amazon.com.br/dp/B0ABCDEF12",
    "title": "Fone Bluetooth XYZ",
    "price": 99.90,
    "oldPrice": 199.90,
    "coupon": "PROMO10",
    "imageUrl": "https://.../foto.jpg"
  }'`;
}

const VERIFY = `// Node.js: confira a assinatura antes de confiar no evento
import crypto from 'node:crypto';
const expected = 'sha256=' + crypto.createHmac('sha256', SEGREDO).update(corpoBruto).digest('hex');
const ok = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(req.headers['x-gabanna-signature']));`;

function outgoingForm(events, h = null, onDone) {
  const m = modal({
    title: h ? 'Editar webhook de saída' : 'Novo webhook de saída',
    body: html`
      <label class="f">Nome<input name="name" value="${h?.name || ''}" placeholder="Ex.: n8n, planilha, meu site"></label>
      <label class="f">URL que vai receber os eventos<input name="url" value="${h?.url || ''}" placeholder="https://..."></label>
      <div><div class="eyebrow" style="margin-bottom:8px">Eventos</div>
        <div class="grid g2" style="gap:8px">${Object.entries(events).map(([k, label]) => html`<label class="row small" style="gap:8px;flex-wrap:nowrap"><input type="checkbox" name="events" data-multi="1" value="${k}" ${(h?.events || ['offer.posted']).includes(k) || h?.events?.includes('*') ? 'checked' : ''}><span><span class="mono">${k}</span><br><span class="faint">${label}</span></span></label>`)}</div></div>`,
    foot: html`<button class="btn ghost" data-x2>Cancelar</button><button class="btn primary" id="save">${icon('check')} Salvar</button>`,
  });
  $('[data-x2]', m.el).onclick = m.close;
  $('#save', m.el).onclick = (e) =>
    act(e.currentTarget, async () => {
      const f = formData(m.el);
      if (!f.events?.length) throw new Error('Marque pelo menos um evento');
      await (h ? api(`/api/webhooks/outgoing/${h.id}`, { method: 'PATCH', body: f }) : post('/api/webhooks/outgoing', f));
      m.close();
      onDone();
    }, 'Webhook salvo');
}

function incomingForm(onDone) {
  const m = modal({
    title: 'Novo endpoint de entrada',
    body: html`
      <label class="f">Nome da integração<input name="name" placeholder="Ex.: Bot do Telegram, n8n, Planilha"></label>
      <label class="f">Ofertas que chegam por aqui<select name="approval">${Object.entries(APPROVAL).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></label>
      <div class="help">Você recebe uma URL secreta. Quem tiver a URL consegue mandar ofertas: guarde como uma senha.</div>`,
    foot: html`<button class="btn ghost" data-x2>Cancelar</button><button class="btn primary" id="save">${icon('plus')} Criar endpoint</button>`,
  });
  $('[data-x2]', m.el).onclick = m.close;
  $('#save', m.el).onclick = (e) =>
    act(e.currentTarget, async () => {
      await post('/api/webhooks/incoming', formData(m.el));
      m.close();
      onDone();
    }, 'Endpoint criado');
}

export async function render(view) {
  let d = null;
  let tab = 'in';
  const urlOf = (h) => `${d.baseUrl}/hooks/in/${h.token}`;

  const draw = () => {
    view.innerHTML = html`
      <div class="topbar">
        <div><h1>Webhooks</h1><div class="sub">Opcional: um endereço para o robô trocar informações com outros programas. Para copiar ofertas dos grupos e postar, você não precisa disto.</div></div>
        <div class="actions">${tab === 'in' ? html`<button class="btn primary" id="new-in">${icon('plus')} Novo endpoint de entrada</button>` : html`<button class="btn primary" id="new-out">${icon('plus')} Novo webhook de saída</button>`}</div>
      </div>
      <div class="tabs-line">
        <button class="${tab === 'in' ? 'on' : ''}" data-tab="in">${icon('plug')} Entrada: receber ofertas <span class="badge">${d.incoming.length}</span></button>
        <button class="${tab === 'out' ? 'on' : ''}" data-tab="out">${icon('send')} Saída: avisar outros sistemas <span class="badge">${d.outgoing.length}</span></button>
        <button class="${tab === 'docs' ? 'on' : ''}" data-tab="docs">${icon('info')} Como usar</button>
      </div>
      ${tab === 'in' ? incoming() : tab === 'out' ? outgoing() : docs()}`;
    wire();
  };

  const incoming = () =>
    d.incoming.length
      ? html`<div class="stack" style="gap:14px">${d.incoming.map((h) => html`<div class="card" data-in="${h.id}">
          <div class="card-h"><div><h3>${h.name}</h3><div class="hint">${h.count || 0} ofertas recebidas${h.lastAt ? ` · última ${ago(h.lastAt)}` : ''}</div></div>
            <div class="row"><label class="switch small"><input type="checkbox" data-act="toggle" ${h.enabled ? 'checked' : ''}><span class="tr"></span>Ativo</label></div></div>
          <div class="stack" style="gap:10px">
            <div class="copy"><input readonly value="${urlOf(h)}" id="u-${h.id}"><button class="btn sm" data-copy="u-${h.id}">${icon('copy')} Copiar URL</button></div>
            <div class="row"><select data-act="approval" style="width:auto">${Object.entries(APPROVAL).map(([k, l]) => html`<option value="${k}" ${h.approval === k ? 'selected' : ''}>${l}</option>`)}</select>
              <button class="btn sm ghost" data-act="curl">${icon('copy')} Copiar exemplo (curl)</button>
              <button class="btn sm ghost" data-act="rotate">${icon('refresh')} Gerar URL nova</button>
              <button class="btn sm bad right" data-act="delete">${icon('trash')} Apagar</button></div>
          </div></div>`)}</div>`
      : emptyState('plug', 'Nenhum endpoint de entrada', 'Use se outro programa for mandar ofertas para o robô. Exemplo: um bot do Telegram envia o link e a oferta entra na sua fila.');

  const outgoing = () =>
    d.outgoing.length
      ? html`<div class="stack" style="gap:14px">${d.outgoing.map((h) => html`<div class="card" data-out="${h.id}">
          <div class="card-h"><div style="min-width:0"><h3>${h.name}</h3><div class="hint mono ellipsis">${h.url}</div></div>
            <label class="switch small"><input type="checkbox" data-act="toggle" ${h.enabled ? 'checked' : ''}><span class="tr"></span>Ativo</label></div>
          <div class="chips" style="margin-bottom:12px">${h.events.map((e) => html`<span class="badge">${e}</span>`)}</div>
          <div class="grid g2">
            <div class="stack" style="gap:8px"><div class="eyebrow">Segredo da assinatura</div>
              <div class="copy"><input type="password" readonly value="${h.secret}" id="s-${h.id}"><button class="btn sm" data-copy="s-${h.id}">${icon('copy')}</button></div>
              <div class="row"><button class="btn sm" data-act="test">${icon('send')} Testar agora</button><button class="btn sm ghost" data-act="edit">${icon('edit')} Editar</button><button class="btn sm ghost" data-act="secret">${icon('refresh')} Novo segredo</button><button class="btn sm bad right" data-act="delete">${icon('trash')}</button></div>
              <div class="small muted">${h.okCount || 0} entregues · ${h.failCount || 0} falhas${h.lastAt ? ` · última ${ago(h.lastAt)}: ${h.lastStatus}` : ''}</div></div>
            <div><div class="eyebrow" style="margin-bottom:8px">Últimas entregas</div>
              ${h.deliveries.length ? html`<table class="table"><tbody>${h.deliveries.slice(0, 6).map((x) => html`<tr><td class="mono small">${x.type}</td><td>${x.error ? html`<span class="badge bad">${x.status || 'erro'}</span>` : html`<span class="badge ok">${x.status}</span>`}</td><td class="faint small">${x.ms} ms${x.attempt > 1 ? ` · tentativa ${x.attempt}` : ''}</td><td class="faint small">${ago(x.at)}</td></tr>`)}</tbody></table>` : html`<div class="faint small">Nenhuma ainda. Clique em Testar agora.</div>`}</div>
          </div></div>`)}</div>`
      : emptyState('send', 'Nenhum webhook de saída', 'Use se outro programa precisar saber o que o robô fez. Exemplo: anotar numa planilha cada oferta postada.');

  const docs = () => html`<div class="grid g2" style="align-items:start">
    <div class="card stack"><h3>Entrada: mandar uma oferta</h3>
      <p class="muted small" style="margin:0">POST JSON para a URL do endpoint. Mande <span class="mono">link</span> (com os dados que tiver) ou <span class="mono">text</span> com a mensagem de promoção inteira, igual chega num grupo: o robô lê preço, cupom e troca os links pelos seus. Também aceita <span class="mono">{"offers": [...]}</span> com até 20.</p>
      <pre class="code">${curlFor(`${d.baseUrl}/hooks/in/SEU_TOKEN`)}</pre>
      <p class="muted small" style="margin:0">Resposta <span class="mono">201</span>: <span class="mono">{"ok":true,"results":[{"status":"queued"|"pending"|"blocked"}]}</span>. Campos opcionais: <span class="mono">scheduledAt</span> (data ISO) para agendar.</p></div>
    <div class="card stack"><h3>Saída: o que você recebe</h3>
      <pre class="code">${`POST https://seu-sistema/...
X-Gabanna-Event: offer.posted
X-Gabanna-Signature: sha256=...

{
  "id": "…",
  "type": "offer.posted",
  "createdAt": "2026-12-15T18:00:00.000Z",
  "message": "Postada em 3 grupo(s): Fone…",
  "data": { "title": "…", "store": "Amazon", "price": 99.9,
            "oldPrice": 199.9, "coupon": "PROMO10",
            "link": "…", "origin": "grupo" }
}`}</pre>
      <pre class="code">${VERIFY}</pre>
      <p class="muted small" style="margin:0">Falhou? A plataforma tenta de novo depois de 5 s, 30 s e 2 min. Responda com 2xx em até 10 s.</p></div>
  </div>`;

  function wire() {
    for (const b of $$('[data-tab]', view)) b.onclick = () => ((tab = b.dataset.tab), draw());
    for (const b of $$('[data-copy]', view)) b.onclick = () => copy($(`#${b.dataset.copy}`, view).value);
    $('#new-in', view) && ($('#new-in', view).onclick = () => incomingForm(load));
    $('#new-out', view) && ($('#new-out', view).onclick = () => outgoingForm(d.events, null, load));
    for (const el of $$('[data-in]', view)) {
      const h = d.incoming.find((x) => x.id === el.dataset.in);
      const patch = (body, msg) => act(null, () => api(`/api/webhooks/incoming/${h.id}`, { method: 'PATCH', body }), msg).then(load);
      for (const b of $$('[data-act]', el)) {
        const a = b.dataset.act;
        if (a === 'toggle') b.onchange = () => patch({ enabled: b.checked }, b.checked ? 'Endpoint ativado' : 'Endpoint desativado');
        if (a === 'approval') b.onchange = () => patch({ approval: b.value }, 'Salvo');
        if (a === 'curl') b.onclick = () => copy(curlFor(urlOf(h)));
        if (a === 'rotate') b.onclick = async () => (await confirmBox('Gerar uma URL nova? A antiga para de funcionar na hora.', { ok: 'Gerar nova' })) && patch({ rotateToken: true }, 'URL nova gerada');
        if (a === 'delete') b.onclick = async () => (await confirmBox(`Apagar o endpoint "${h.name}"?`, { ok: 'Apagar', danger: true })) && act(b, () => del(`/api/webhooks/incoming/${h.id}`), 'Apagado').then(load);
      }
    }
    for (const el of $$('[data-out]', view)) {
      const h = d.outgoing.find((x) => x.id === el.dataset.out);
      for (const b of $$('[data-act]', el)) {
        const a = b.dataset.act;
        if (a === 'toggle') b.onchange = () => act(null, () => api(`/api/webhooks/outgoing/${h.id}`, { method: 'PATCH', body: { enabled: b.checked } }), 'Salvo').then(load);
        if (a === 'edit') b.onclick = () => outgoingForm(d.events, h, load);
        if (a === 'secret') b.onclick = async () => (await confirmBox('Gerar um segredo novo? Atualize no sistema que recebe.', { ok: 'Gerar' })) && act(b, () => api(`/api/webhooks/outgoing/${h.id}`, { method: 'PATCH', body: { rotateSecret: true } }), 'Segredo novo gerado').then(load);
        if (a === 'test') b.onclick = () =>
          act(b, async () => {
            const r = await post(`/api/webhooks/outgoing/${h.id}/test`);
            if (r.item.error) throw new Error(`Falhou: ${r.item.error}`);
            return r;
          }, (r) => `Entregue: HTTP ${r.item.status} em ${r.item.ms} ms`).then(load);
        if (a === 'delete') b.onclick = async () => (await confirmBox(`Apagar o webhook "${h.name}"?`, { ok: 'Apagar', danger: true })) && act(b, () => del(`/api/webhooks/outgoing/${h.id}`), 'Apagado').then(load);
      }
    }
  }

  async function load() {
    d = await api('/api/webhooks');
    draw();
  }
  await load();
}
