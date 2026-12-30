import { liveReload } from '../app.js';
import { api, post, html, icon, $, $$, act, num, dateTime, storeChip, emptyState } from '../core.js';

export async function render(view) {
  let days = 7;
  let d = null;

  const table = (head, rows, empty) =>
    rows.length ? html`<table class="table"><thead><tr><th>${head}</th><th style="text-align:right">Cliques</th><th style="text-align:right">Pessoas</th></tr></thead><tbody>${rows}</tbody></table>` : html`<div class="muted small">${empty}</div>`;
  const row = (name, x) => html`<tr><td>${name}</td><td style="text-align:right"><b>${num(x.clicks)}</b></td><td style="text-align:right">${num(x.people)}</td></tr>`;
  const top = (o) => Object.entries(o).sort((a, b) => b[1].clicks - a[1].clicks);

  const draw = () => {
    const on = d.settings.filter((g) => g.on).length;
    const max = Math.max(1, ...d.byDay.map((x) => x.clicks));
    view.innerHTML = html`
      <div class="topbar">
        <div><h1>Cliques</h1><div class="sub">Quantas vezes abriram os links das suas ofertas, por loja, grupo e produto.</div></div>
        <div class="seg">${[[1, 'Hoje'], [7, '7 dias'], [30, '30 dias']].map(([n, l]) => html`<button class="${days === n ? 'on' : ''}" data-days="${n}">${l}</button>`)}</div>
      </div>
      ${d.canTrack ? '' : html`<div class="alert warn" style="margin-bottom:16px">${icon('alert')}<div><b>Contagem pausada: falta um domínio próprio.</b> Com o endereço da hospedagem o link ficava comprido e estranho no grupo, então os posts saem com o link normal da loja. Com um domínio seu (ex.: gabannapromos.com.br) em Configurações → Plataforma e conta → Endereço público, a contagem volta sozinha.</div></div>`}
      <div class="grid g3" style="margin-bottom:16px">
        <div class="card kpi"><span class="ic">${icon('link')}</span><div class="eyebrow">Cliques</div><div class="v">${num(d.total.clicks)}</div><div class="s">vezes que abriram um link</div></div>
        <div class="card kpi"><span class="ic">${icon('users')}</span><div class="eyebrow">Pessoas</div><div class="v">${num(d.total.people)}</div><div class="s">aproximado: um aparelho por oferta e por dia</div></div>
        <div class="card kpi"><span class="ic">${icon('send')}</span><div class="eyebrow">Ofertas com contagem</div><div class="v">${num(d.posts)}</div><div class="s">${d.posts ? `${(d.total.clicks / d.posts).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} cliques por oferta` : 'nenhuma ainda'}</div></div>
      </div>
      <div class="card" id="cfg" style="margin-bottom:16px"><div class="card-h"><div><h3>Grupos com contagem</h3><div class="hint">${on && !d.canTrack ? `Marcada em ${on} de ${d.settings.length}, mas pausada até ter domínio próprio.` : on ? `Ligada em ${on} de ${d.settings.length}.` : 'Desligada. Comece por um grupo e compare.'}</div></div><button class="btn primary" id="save">${icon('check')} Salvar</button></div>
        ${d.settings.length ? html`<div class="stack" style="gap:10px">${d.settings.map((g) => html`<label class="switch"><input type="checkbox" data-jid="${g.jid}" ${g.on ? 'checked' : ''}><span class="tr"></span>${g.name}</label>`)}</div>` : html`<div class="muted small">Escolha primeiro onde postar em <a href="#/grupos">Grupos</a>.</div>`}
        <div class="help" style="margin-top:12px">Nos grupos ligados, o link do post passa a ser <span class="mono">${d.example}</span>, que conta o clique e abre a loja com o seu link de afiliado. Vale para os próximos posts. Amazon fica de fora, porque o programa dela é restritivo com links que escondem o destino.</div></div>
      ${days > 1 && d.total.clicks ? html`<div class="card" style="margin-bottom:16px"><div class="card-h"><h3>Por dia</h3></div><table class="table"><tbody>${d.byDay.filter((x) => x.clicks).reverse().map((x) => html`<tr><td style="width:80px">${x.day.slice(8)}/${x.day.slice(5, 7)}</td><td><div style="height:10px;border-radius:4px;background:var(--accent);width:${Math.max(1, Math.round((x.clicks / max) * 100))}%"></div></td><td style="text-align:right;width:80px"><b>${num(x.clicks)}</b></td></tr>`)}</tbody></table></div>` : ''}
      <div class="grid g2" style="align-items:start;margin-bottom:16px">
        <div class="card"><div class="card-h"><h3>Por loja</h3></div>${table('Loja', top(d.stores).map(([s, x]) => row(storeChip(s), x)), 'Sem cliques neste período.')}</div>
        <div class="card"><div class="card-h"><h3>Por grupo</h3></div>${table('Grupo', top(d.groups).map(([, x]) => row(x.name, x)), 'Sem cliques neste período.')}</div>
      </div>
      <div class="card"><div class="card-h"><h3>Ofertas mais clicadas</h3></div>
        ${d.offers.length ? table('Oferta', d.offers.map((o) => row(html`<b>${o.title}</b><div class="faint small">${storeChip(o.store)} ${dateTime(o.at)}</div>`, o)), '') : emptyState('link', 'Nenhuma oferta com contagem', 'Ligue a contagem num grupo. As próximas ofertas postadas nele aparecem aqui.')}
        <div class="help" style="margin-top:12px">Clique não é venda. As vendas e comissões aparecem no portal de afiliado de cada loja.</div></div>`;
    for (const b of $$('[data-days]', view)) b.onclick = () => ((days = Number(b.dataset.days)), load());
    $('#save', view).onclick = (e) =>
      act(e.currentTarget, () => post('/api/clicks/settings', { groups: $$('[data-jid]', view).filter((x) => x.checked).map((x) => x.dataset.jid) }), 'Contagem salva').then((r) => r && load());
  };

  async function load() {
    d = await api(`/api/clicks?days=${days}`);
    draw();
  }
  await load();
  // não mexe na tela enquanto há grupo marcado sem salvar
  const editing = () => $$('[data-jid]', view).some((x) => x.checked !== d.settings.find((g) => g.jid === x.dataset.jid).on);
  return liveReload(() => editing() || load(), /^offer\.posted/);
}
