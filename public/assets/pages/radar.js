import { api, post, html, icon, $, $$, act, toast, ago, inT, brl, storeChip, emptyState } from '../core.js';

const STATUS = {
  queued: ['Na fila', 'ok'],
  pending: ['Aguardando aprovação', 'warn'],
  blocked: ['Barrada', 'bad'],
  ignored: ['Ignorada', ''],
};
const STORES = ['Mercado Livre', 'Shopee', 'Amazon', 'Magalu'];

export async function render(view) {
  let data = await api('/api/radar');
  let filter = 'added';
  let tick = null;

  const draw = () => {
    const { config: c, state: s } = data;
    const t = s.totals;
    const rows = s.results.filter((r) => (filter === 'all' ? true : filter === 'added' ? r.status === 'queued' || r.status === 'pending' : r.status === filter));
    view.innerHTML = html`
      <div class="topbar">
        <div><h1>Radar de ofertas</h1><div class="sub">Procura promoções em sites de ofertas e manda para a sua fila já com o seu link de afiliado.</div></div>
        <div class="actions">
          <button class="btn" id="test">${icon('pulse')} Testar conexão</button>
          <button class="btn primary" id="run" ${s.running ? 'disabled' : ''}>${icon('radar')} ${s.running ? 'Buscando…' : 'Buscar agora'}</button>
        </div>
      </div>

      <div class="strip">
        <div><span class="dot ${c.enabled ? (s.lastError ? 'warn' : 'ok') : ''}"></span><div><div class="eyebrow">Radar</div><b>${c.enabled ? 'Ligado' : 'Desligado'}</b><span class="small muted">${c.enabled ? ` a cada ${c.everyMinutes} min` : ' só quando você clicar'}</span></div></div>
        <div>${icon('clock')}<div><div class="eyebrow">Próxima busca</div><b id="next">${s.nextRun ? inT(s.nextRun) : '—'}</b><span class="small muted">${s.lastRun ? ` · última ${ago(s.lastRun)}` : ''}</span></div></div>
        <div>${icon('box')}<div><div class="eyebrow">Encontradas</div><b>${t.found}</b><span class="small muted"> ${t.queued + t.pending} viraram post</span></div></div>
        <div>${icon('history')}<div><div class="eyebrow">Já vistas</div><b>${s.seen}</b><span class="small muted"> não voltam a entrar</span></div></div>
      </div>
      ${s.lastError ? html`<div class="alert" style="margin-bottom:16px">${icon('alert')}<div><b>Última busca deu erro:</b> ${s.lastError}</div></div>` : ''}

      <div class="grid g-main">
        <div class="card">
          <div class="card-h"><h3>O que o radar encontrou</h3>
            <div class="seg">${[['added', 'Viraram post'], ['blocked', 'Barradas'], ['ignored', 'Ignoradas'], ['all', 'Tudo']].map(([k, l]) => html`<button class="${filter === k ? 'on' : ''}" data-f="${k}">${l}</button>`)}</div>
          </div>
          ${rows.length
            ? html`<div class="list">${rows.map(row)}</div>`
            : emptyState('radar', 'Nada por aqui ainda', s.results.length ? 'Nenhuma oferta com esse filtro.' : 'Clique em “Buscar agora” para a primeira busca.')}
        </div>

        <div class="stack">
          <div class="card" id="cfg">
            <div class="card-h"><h3>Configuração</h3><button class="btn primary sm" id="save">${icon('check')} Salvar</button></div>
            <div class="stack">
              <label class="switch"><input type="checkbox" name="enabled" ${c.enabled ? 'checked' : ''}><span class="tr"></span>Buscar sozinho</label>
              <div class="grid g2">
                <label class="f">A cada (min)<input name="everyMinutes" type="number" min="5" max="720" value="${c.everyMinutes}" placeholder="Ex.: 20"></label>
                <label class="f">Máximo por busca<input name="maxPerRun" type="number" min="1" max="30" value="${c.maxPerRun}" placeholder="Ex.: 8"></label>
              </div>
              <div><div class="eyebrow" style="margin-bottom:6px">Lojas</div>
                <div class="chips">${STORES.map((st) => html`<label class="chip ${c.stores.includes(st) ? 'on' : ''}"><input type="checkbox" hidden data-store="${st}" ${c.stores.includes(st) ? 'checked' : ''}>${st}</label>`)}</div></div>
              <label class="f">Só com estas palavras (uma por linha, opcional)<textarea name="keywords" rows="3" style="font-family:var(--font)" placeholder="Uma por linha. Ex.:&#10;air fryer&#10;tênis">${c.keywords.join('\n')}</textarea></label>
              <label class="f">Nunca com estas palavras<textarea name="blockWords" rows="3" style="font-family:var(--font)" placeholder="Uma por linha. Ex.:&#10;usado&#10;recondicionado">${c.blockWords.join('\n')}</textarea></label>
              <div class="help">As ofertas passam pelos seus filtros, regras de cupom e pela aprovação, como as copiadas dos grupos. Link que não vira seu é descartado.</div>
            </div>
          </div>

          <div class="card">
            <div class="card-h"><h3>Fontes</h3></div>
            <div class="stack">
              <label class="switch"><input type="checkbox" id="pelando" ${c.pelando ? 'checked' : ''}><span class="tr"></span><span><b>Pelando</b> <span class="muted small">pelando.com.br · ofertas recentes</span></span></label>
              <label class="f">Temperatura mínima no Pelando (votos da comunidade)<input id="minTemperature" type="number" min="0" value="${c.minTemperature}" placeholder="Ex.: 100"></label>
              <div class="eyebrow" style="margin-top:4px">Feeds RSS</div>
              <div id="rss" class="stack">${c.rss.map((f, i) => rssRow(f, i))}</div>
              <button class="btn sm" id="add-rss">${icon('plus')} Adicionar feed</button>
              <div class="help">Qualquer site ou canal de promoções que tenha RSS (normalmente termina em <span class="mono">/feed</span> ou <span class="mono">/rss</span>).</div>
            </div>
          </div>
        </div>
      </div>`;

    for (const b of $$('[data-f]', view)) b.onclick = () => ((filter = b.dataset.f), draw());
    for (const i of $$('[data-store]', view)) i.onchange = () => i.parentElement.classList.toggle('on', i.checked);
    $('#add-rss', view).onclick = () => {
      $('#rss', view).insertAdjacentHTML('beforeend', String(rssRow({ name: '', url: '', enabled: true }, Date.now())));
      wireRss();
    };
    wireRss();
    $('#save', view).onclick = (e) => act(e.currentTarget, save, 'Radar salvo');
    $('#run', view).onclick = (e) => act(e.currentTarget, run);
    $('#test', view).onclick = (e) =>
      act(e.currentTarget, async () => {
        const r = await api('/api/radar/test');
        toast(`Pelando respondeu: ${r.count} ofertas recentes`);
      });
  };

  const wireRss = () => {
    for (const b of $$('[data-rm]', view)) b.onclick = () => b.closest('.rss').remove();
  };

  async function save() {
    const cfg = $('#cfg', view);
    const body = {
      enabled: cfg.querySelector('[name=enabled]').checked,
      everyMinutes: cfg.querySelector('[name=everyMinutes]').value,
      maxPerRun: cfg.querySelector('[name=maxPerRun]').value,
      stores: $$('[data-store]', view).filter((i) => i.checked).map((i) => i.dataset.store),
      keywords: cfg.querySelector('[name=keywords]').value,
      blockWords: cfg.querySelector('[name=blockWords]').value,
      pelando: $('#pelando', view).checked,
      minTemperature: $('#minTemperature', view).value,
      rss: $$('.rss', view).map((r) => ({ name: r.querySelector('[data-k=name]').value, url: r.querySelector('[data-k=url]').value, enabled: r.querySelector('[data-k=enabled]').checked })),
    };
    await post('/api/radar/settings', body);
    data = await api('/api/radar');
    draw();
  }

  async function run() {
    data.state.running = true;
    draw();
    const r = await post('/api/radar/run');
    data = await api('/api/radar');
    filter = 'all';
    draw();
    const added = (r.results || []).filter((x) => x.status === 'queued' || x.status === 'pending').length;
    toast(r.error ? `Erro: ${r.error}` : `${(r.results || []).length} ofertas vistas · ${added} foram para a fila`, r.error ? 'error' : 'ok');
  }

  draw();
  tick = setInterval(async () => {
    if (document.activeElement?.closest?.('#cfg, .rss')) return; // não atrapalha quem está digitando
    const fresh = await api('/api/radar').catch(() => null);
    if (fresh && (fresh.state.lastRun !== data.state.lastRun || fresh.state.running !== data.state.running)) {
      data = fresh;
      draw();
    }
  }, 15e3);
  return () => clearInterval(tick);
}

function row(r) {
  const [label, cls] = STATUS[r.status] || [r.status, ''];
  return html`<div class="item">
    ${r.image ? html`<img class="th" src="${r.image}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.outerHTML='&lt;span class=&quot;th none&quot;&gt;&lt;/span&gt;'">` : html`<span class="th none"></span>`}
    <div style="min-width:0;flex:1">
      <div class="ellipsis"><b>${r.title || '(sem título)'}</b></div>
      <div class="small muted row" style="gap:8px;margin-top:2px">${r.store ? storeChip(r.store) : ''}${r.price ? html`<span>${brl(r.price)}</span>` : ''}${r.temperature != null ? html`<span>${r.temperature}°</span>` : ''}<span>${r.source}</span>${r.reason ? html`<span class="faint">· ${r.reason}</span>` : ''}</div>
    </div>
    <div class="stack" style="align-items:flex-end;gap:4px;flex:none">
      <span class="badge ${cls}">${label}</span>
      <span class="faint small">${ago(r.at)}${r.url ? html` · <a href="${r.url}" target="_blank" rel="noopener">ver</a>` : ''}</span>
    </div>
  </div>`;
}

const rssRow = (f, i) => html`<div class="rss row" style="gap:8px;flex-wrap:nowrap">
  <input type="checkbox" data-k="enabled" title="Ativo" ${f.enabled !== false ? 'checked' : ''}>
  <input data-k="name" placeholder="Nome" value="${f.name}" style="width:110px">
  <input data-k="url" placeholder="https://site.com/feed" value="${f.url}" style="flex:1;min-width:0">
  <button class="btn ghost sm" data-rm="${i}" title="Remover">${icon('trash')}</button>
</div>`;
