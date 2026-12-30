import { api, post, html, icon, $, $$, act, modal, formData, storeChip, phone, emptyState } from '../core.js';
import { refreshOverview } from '../app.js';

export const VARS = [
  ['{titulo}', 'nome curto do produto'], ['{preco_por}', 'preço'], ['{preco_de}', 'preço antigo'], ['{desconto}', '% de desconto'],
  ['{parcelas}', 'parcelamento'], ['{preco_cupom}', 'preço com cupom'], ['{cupom}', 'código do cupom'], ['{loja}', 'nome da loja'],
  ['{link}', 'seu link (obrigatório)'], ['{rodape}', 'rodapé padrão'], ['{{#cupom}}...{{/cupom}}', 'só aparece se tiver cupom'],
];

function customize(g, s, stores, onDone) {
  const m = modal({
    title: `Personalizar: ${g.name}`,
    wide: true,
    body: html`<div class="grid g2" style="align-items:start">
      <div class="stack">
        <label class="switch"><input type="checkbox" name="paused" ${s.paused ? 'checked' : ''}><span class="tr"></span>Pausar este grupo (não recebe nada)</label>
        <div><div class="eyebrow" style="margin-bottom:8px">Lojas que este grupo recebe</div>
          <div class="chips">${stores.map((st) => html`<label class="chip ${!s.stores?.length || s.stores.includes(st) ? 'on' : ''}" style="cursor:pointer"><input type="checkbox" name="stores" data-multi="1" value="${st}" ${s.stores?.includes(st) ? 'checked' : ''} hidden>${storeChip(st)}</label>`)}</div>
          <div class="help" style="margin-top:6px">Nenhuma marcada = recebe todas. Ex.: um grupo só de Shopee, outro só de Amazon.</div></div>
        <div><div class="eyebrow" style="margin-bottom:8px">Horário deste grupo</div>
          <div class="row" style="gap:8px;align-items:center">das <input name="fromHour" type="number" min="0" max="23" value="${s.fromHour ?? ''}" style="width:80px" placeholder="—"> às <input name="toHour" type="number" min="0" max="24" value="${s.fromHour != null ? s.toHour : ''}" style="width:80px" placeholder="—"> horas</div>
          <div class="help" style="margin-top:6px">Em branco = recebe o dia todo. Fora do horário o grupo é pulado e a oferta espera ou vai para outro grupo. Pode virar a noite (das 20 às 6).</div></div>
        <label class="f">Cabeçalho (vai antes de todo post deste grupo)<textarea name="header" style="min-height:56px" placeholder="Ex.: 🔥 OFERTA VIP 🔥">${s.header || ''}</textarea></label>
        <label class="f">Rodapé (vai depois)<textarea name="footer" style="min-height:56px" placeholder="Ex.: Convide amigos: https://chat.whatsapp.com/...">${s.footer || ''}</textarea></label>
        <label class="f">Modelo próprio (opcional: em branco usa o modelo da loja)<textarea name="template" style="min-height:170px" placeholder="*{titulo}*&#10;&#10;💸 {preco_por}&#10;🔗 {link}">${s.template || ''}</textarea></label>
        <details><summary class="small muted" style="cursor:pointer">Variáveis do modelo</summary><div class="kv" style="margin-top:8px">${VARS.map(([v, d]) => html`<dt class="mono">${v}</dt><dd style="font-family:var(--font)">${d}</dd>`)}</div></details>
      </div>
      <div class="stack"><div class="eyebrow">Prévia com uma oferta de exemplo</div><div id="ph"></div></div>
    </div>`,
    foot: html`<button class="btn ghost" data-x2>Cancelar</button><button class="btn primary" id="save">${icon('check')} Salvar grupo</button>`,
  });
  const el = m.el;
  $('[data-x2]', el).onclick = m.close;
  for (const c of $$('.chip input', el)) c.onchange = () => {
    const any = $$('.chip input:checked', el).length;
    for (const x of $$('.chip input', el)) x.parentNode.classList.toggle('on', !any || x.checked);
  };
  let t = null;
  const preview = async () => {
    const f = formData(el);
    const r = await post('/api/preview/template', f).catch((err) => ({ text: `⚠️ ${err.message}` }));
    $('#ph', el).innerHTML = phone({ group: g.name, sub: f.paused ? 'pausado' : `${g.size} participantes`, text: r.text, image: '/logo.png', link: 'https://meli.la/exemplo' });
  };
  el.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(preview, 250);
  });
  preview();
  $('#save', el).onclick = (e) =>
    act(e.currentTarget, async () => {
      await post(`/api/group-settings/${encodeURIComponent(g.id)}`, { ...formData(el), name: g.name });
      m.close();
      onDone();
    }, 'Grupo salvo');
}

export async function render(view) {
  let d = null;
  let filter = 'post';
  let q = '';

  const draw = () => {
    const role = (id) => (d.posting.includes(id) ? 'post' : d.sources.includes(id) ? 'source' : 'none');
    // grupos configurados que não vieram na lista (WhatsApp desconectado) continuam aparecendo
    const known = new Map(d.groups.map((g) => [g.id, g]));
    for (const id of [...d.posting, ...d.sources]) if (!known.has(id)) known.set(id, { id, name: d.settings[id]?.name || id.split('@')[0], size: 0, offline: true });
    const list = [...known.values()].filter((g) => (filter === 'all' || role(g.id) === filter) && g.name.toLowerCase().includes(q.toLowerCase()));
    view.innerHTML = html`
      <div class="topbar">
        <div><h1>Grupos</h1><div class="sub">Onde postar, de onde copiar ofertas e a mensagem de cada grupo.</div></div>
        <div class="actions"><button class="btn" id="refresh">${icon('refresh')} Atualizar lista do WhatsApp</button></div>
      </div>
      ${d.whatsapp !== 'conectado' ? html`<div class="alert warn" style="margin-bottom:16px">${icon('alert')}<div>WhatsApp ${d.whatsapp}: a lista de grupos aparece quando conectar. <a href="#/conexoes">Conectar →</a></div></div>` : ''}
      <div class="grid g3" style="margin-bottom:16px">
        <div class="card kpi"><div class="eyebrow">Postando em</div><div class="v">${d.posting.length}</div><div class="s">grupos de destino</div></div>
        <div class="card kpi"><div class="eyebrow">Copiando de</div><div class="v">${d.sources.length}</div><div class="s">grupos fonte de ofertas</div></div>
        <div class="card kpi"><div class="eyebrow">Personalizados</div><div class="v">${Object.values(d.settings).filter((s) => s.template || s.header || s.footer || s.stores?.length || s.paused).length}</div><div class="s">com mensagem ou lojas próprias</div></div>
      </div>
      <div class="card">
        <div class="row spread" style="margin-bottom:14px">
          <div class="seg">${[['post', 'Postando'], ['source', 'Copiando de'], ['none', 'Sem uso'], ['all', 'Todos']].map(([id, l]) => html`<button class="${filter === id ? 'on' : ''}" data-f="${id}">${l}</button>`)}</div>
          <input id="q" placeholder="Buscar grupo..." value="${q}" style="max-width:260px">
        </div>
        ${list.length
          ? html`<table class="table"><thead><tr><th>Grupo</th><th>Função</th><th>Mensagem</th><th></th></tr></thead><tbody>${list.map((g) => {
              const s = d.settings[g.id] || {};
              const r = role(g.id);
              const isCtl = g.id === d.control;
              return html`<tr data-id="${g.id}">
                <td><b>${g.name}</b><div class="faint small">${g.offline ? 'fora da lista (WhatsApp desconectado?)' : `${g.size} participantes`}${isCtl ? ' · grupo de controle' : ''}</div></td>
                <td>${isCtl ? html`<span class="badge info">controle</span>` : html`<div class="seg">${[['post', 'Postar'], ['source', 'Copiar de'], ['none', '—']].map(([id, l]) => html`<button class="${r === id ? 'on' : ''}" data-role="${id}">${l}</button>`)}</div>`}</td>
                <td>${r === 'post' ? html`<div class="row" style="gap:6px">${s.paused ? html`<span class="badge warn">pausado</span>` : ''}${s.template ? html`<span class="badge accent">modelo próprio</span>` : ''}${s.header || s.footer ? html`<span class="badge">cabeçalho/rodapé</span>` : ''}${s.stores?.length ? html`<span class="badge">só ${s.stores.join(', ')}</span>` : ''}${s.fromHour != null ? html`<span class="badge info">${s.fromHour}h–${s.toHour}h</span>` : ''}${!s.paused && !s.template && !s.header && !s.footer && !s.stores?.length && s.fromHour == null ? html`<span class="faint small">padrão</span>` : ''}</div>` : html`<span class="faint small">—</span>`}</td>
                <td style="text-align:right">${r === 'post' ? html`<button class="btn sm" data-custom>${icon('edit')} Personalizar</button>` : ''}</td></tr>`;
            })}</tbody></table>`
          : emptyState('users', 'Nenhum grupo aqui', filter === 'post' ? 'Escolha "Postar" num grupo da aba Todos.' : 'Troque o filtro acima.')}
      </div>`;

    for (const b of $$('[data-f]', view)) b.onclick = () => ((filter = b.dataset.f), draw());
    $('#q', view).oninput = (e) => {
      q = e.target.value;
      const pos = e.target.selectionStart;
      draw();
      const i = $('#q', view);
      i.focus();
      i.setSelectionRange(pos, pos);
    };
    $('#refresh', view).onclick = (e) => act(e.currentTarget, () => load(true), 'Lista atualizada');
    for (const tr of $$('tr[data-id]', view)) {
      const id = tr.dataset.id;
      for (const b of $$('[data-role]', tr)) b.onclick = () =>
        act(b, async () => {
          const r = await post(`/api/group-role/${encodeURIComponent(id)}`, { role: b.dataset.role });
          Object.assign(d, { posting: r.posting, sources: r.sources });
          draw();
          refreshOverview();
        }, b.dataset.role === 'post' ? 'Vai receber as ofertas' : b.dataset.role === 'source' ? 'Ofertas deste grupo serão copiadas' : 'Grupo sem uso');
      const c = $('[data-custom]', tr);
      if (c) c.onclick = () => customize(known.get(id), d.settings[id] || {}, d.stores, () => load());
    }
  };

  async function load(refresh = false) {
    d = await api(`/api/group-settings${refresh ? '?refresh=1' : ''}`);
    draw();
  }
  await load();
}
