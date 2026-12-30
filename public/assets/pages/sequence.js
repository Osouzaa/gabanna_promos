import { liveReload } from '../app.js';
import { api, post, html, icon, $, $$, act, num, storeChip, emptyState } from '../core.js';

export async function render(view) {
  let d = null;
  let steps = [];
  let enabled = false;
  let dirty = false;

  const plural = (n) => (n === 1 ? '1 oferta' : `${num(n)} ofertas`);
  const phrase = () => steps.map((s) => `${s.count || '?'} ${s.store}`).join(', depois ');
  const info = (store) => d.stores.find((s) => s.store === store);

  // o que muda sozinho em cada etapa: em que ponto está e quantas ofertas a loja tem
  const stepInfo = (s, i) => {
    const st = info(s.store);
    const now = d.position && !dirty && d.position.i === i;
    return html`${now ? html`<span class="badge accent">agora: ${d.position.n} de ${s.count}</span>` : ''}
      ${!st.connected ? html`<span class="badge bad">não conectada</span>` : st.queued ? html`<span class="muted small">${plural(st.queued)} na fila</span>` : html`<span class="badge warn">nada na fila: será pulada</span>`}`;
  };
  const stepRow = (s, i) => {
    return html`<div class="row" style="gap:10px;padding:12px 0;border-top:1px solid var(--line)" data-i="${i}">
      <span class="mono faint" style="width:22px">${i + 1}.</span>
      <input type="number" min="1" max="50" value="${s.count}" data-count-of style="width:84px" aria-label="Quantidade da etapa ${i + 1}">
      <select data-store style="width:180px" aria-label="Loja da etapa ${i + 1}">${d.stores.filter((x) => x.connected || x.store === s.store).map((x) => html`<option ${x.store === s.store ? 'selected' : ''}>${x.store}</option>`)}</select>
      <span class="row" style="gap:10px" data-info>${stepInfo(s, i)}</span>
      <div class="row right" style="gap:4px">
        <button class="btn sm ghost" data-a="up" title="Subir" ${i ? '' : 'disabled'}>↑</button>
        <button class="btn sm ghost" data-a="down" title="Descer" ${i < steps.length - 1 ? '' : 'disabled'}>↓</button>
        <button class="btn sm ghost" data-a="del" title="Remover">${icon('trash')}</button>
      </div></div>`;
  };

  const nextUp = () => html`<div class="card-h"><div><h3>Próximas a sair</h3><div class="hint">${d.position ? 'Pela sequência salva.' : 'Pela ordem atual, sem sequência.'} Atualiza sozinho.</div></div></div>
          ${d.preview.length ? html`<table class="table"><tbody>${d.preview.map((o, i) => html`<tr><td class="mono faint" style="width:32px">${i + 1}</td><td style="width:140px">${storeChip(o.store)}</td><td><div style="display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden">${o.title}</div>${o.ahead ? html`<span class="badge">passa na frente</span>` : ''}</td></tr>`)}</tbody></table>` : emptyState('queue', 'Fila vazia', 'Quando chegarem ofertas, a ordem aparece aqui.')}`;
  const storeRows = () => html`${d.stores.map((s) => html`<tr><td>${storeChip(s.store)}${s.connected ? '' : html` <a class="small" href="#/conexoes">conectar</a>`}</td><td style="text-align:right"><b>${num(s.queued)}</b></td><td style="text-align:right">${num(s.postedToday)}</td></tr>`)}`;

  // só a parte que muda sozinha: não mexe no que você está digitando
  const paintLive = () => {
    $('#next-up', view).innerHTML = String(nextUp());
    $('#store-rows', view).innerHTML = String(storeRows());
    for (const el of $$('[data-i]', view)) $('[data-info]', el).innerHTML = String(stepInfo(steps[el.dataset.i], Number(el.dataset.i)));
  };

  const draw = () => {
    const connected = d.stores.filter((s) => s.connected);
    view.innerHTML = html`
      <div class="topbar">
        <div><h1>Sequência de lojas</h1><div class="sub">Quantas ofertas de cada loja saem antes de passar para a próxima. No fim, recomeça.</div></div>
        <div class="actions"><button class="btn primary" id="save">${icon('check')} Salvar</button></div>
      </div>
      <div class="card" style="margin-bottom:16px"><div class="card-h"><div><h3>Ordem das lojas</h3><div class="hint" id="phrase"></div></div>
          <label class="switch"><input type="checkbox" id="on" ${enabled ? 'checked' : ''}><span class="tr"></span>Usar a sequência</label></div>
        ${steps.map(stepRow)}
        <div class="row" style="gap:8px;padding-top:14px;border-top:1px solid var(--line)">
          ${connected.length ? connected.map((s) => html`<button class="btn sm" data-add="${s.store}">${icon('plus')} ${s.store}</button>`) : html`<span class="muted small">Nenhuma loja conectada. Conecte em <a href="#/conexoes">Conexões</a>.</span>`}
        </div>
        <div class="help" style="margin-top:12px">Se a loja da vez não tiver oferta na fila, o robô passa para a próxima etapa em vez de ficar parado. Ofertas no topo, agendadas ou adicionadas por você saem antes e não contam. Lojas fora da sequência só saem quando as outras acabam.</div></div>
      <div class="grid g2" style="align-items:start">
        <div class="card" id="next-up">${nextUp()}</div>
        <div class="card"><div class="card-h"><h3>Suas lojas</h3></div><table class="table"><thead><tr><th>Loja</th><th style="text-align:right">Na fila</th><th style="text-align:right">Postadas hoje</th></tr></thead><tbody id="store-rows">${storeRows()}</tbody></table></div>
      </div>`;
    paintPhrase();
    $('#on', view).onchange = (e) => {
      enabled = e.target.checked;
      dirty = true;
      paintPhrase();
    };
    for (const b of $$('[data-add]', view)) b.onclick = () => change(() => steps.push({ store: b.dataset.add, count: 3 }));
    for (const el of $$('[data-i]', view)) {
      const i = Number(el.dataset.i);
      $('[data-count-of]', el).oninput = (e) => {
        steps[i].count = Number(e.target.value);
        dirty = true;
        paintPhrase();
      };
      $('[data-store]', el).onchange = (e) => change(() => (steps[i].store = e.target.value));
      const move = (to) => change(() => steps.splice(to, 0, ...steps.splice(i, 1)));
      $('[data-a=up]', el).onclick = () => move(i - 1);
      $('[data-a=down]', el).onclick = () => move(i + 1);
      $('[data-a=del]', el).onclick = () => change(() => steps.splice(i, 1));
    }
    $('#save', view).onclick = (e) =>
      act(e.currentTarget, () => post('/api/sequence', { enabled, steps }), enabled ? 'Sequência ligada' : 'Salvo. A sequência está desligada').then((r) => r && load());
  };

  const paintPhrase = () => {
    $('#phrase', view).textContent = (steps.length ? `${phrase()}, e recomeça.` : 'Adicione uma loja para começar.') + (dirty ? ' Ainda não salva.' : enabled ? '' : ' Desligada.');
  };
  const change = (fn) => {
    fn();
    dirty = true;
    draw();
  };

  let seq = 0;
  const saved = (x) => JSON.stringify([x.enabled, x.steps]);
  async function sync() {
    const mine = ++seq;
    const next = await api('/api/sequence');
    if (mine !== seq) return; // você salvou enquanto a resposta vinha
    const changed = saved(next) !== saved(d); // alguém mudou a sequência em outra tela
    const stores = next.stores.some((s, i) => s.connected !== d.stores[i].connected);
    d = next;
    if (!dirty && changed) return adopt();
    if (stores) return draw();
    paintLive();
  }

  async function load() {
    seq++;
    d = await api('/api/sequence');
    adopt();
  }
  function adopt() {
    steps = d.steps.map((s) => ({ ...s }));
    enabled = d.enabled;
    dirty = false;
    if (!steps.length) {
      // primeira vez: já deixa montado o exemplo mais comum, para só conferir e salvar
      steps = [{ store: 'Shopee', count: 3 }, { store: 'Mercado Livre', count: 5 }].filter((s) => info(s.store).connected);
      dirty = enabled = steps.length > 0;
    }
    draw();
  }
  await load();
  return liveReload(sync, /^(offer|audit\.change|connection)/);
}
