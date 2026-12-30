import { api, post, html, icon, $, $$, act, toast, ago, dateTime, num, brl, storeChip, emptyState, confirmBox, thumbStyle, copy } from '../core.js';

const TABS = [
  ['publicados', 'Publicados pela plataforma', 'history'],
  ['perfil', 'Posts do perfil', 'image'],
  ['nova', 'Nova publicação', 'plus'],
  ['meta', 'Conexão com a Meta', 'shield'],
];

export async function render(view) {
  let data = await api('/api/instagram');
  let tab = location.hash.includes('tab=') ? location.hash.split('tab=')[1] : data.status.connected ? 'publicados' : 'meta';
  let media = null;
  let diag = null;
  let pick = null; // oferta escolhida no compositor

  const draw = () => {
    const s = data.status;
    const p = data.profile;
    const ok = data.posts.filter((x) => x.ok);
    const week = ok.filter((x) => x.at > Date.now() - 7 * 86400e3).length;
    const fails = data.posts.filter((x) => !x.ok).length;
    view.innerHTML = html`
      <div class="topbar">
        <div><h1>Instagram</h1><div class="sub">O que a marca publicou, como foi publicado e se a conexão com a Meta está saudável.</div></div>
        <div class="actions">
          <button class="btn" id="refresh">${icon('refresh')} Atualizar</button>
          ${s.connected ? '' : html`<a class="btn primary" href="#/conexoes">${icon('plug')} Conectar conta</a>`}
        </div>
      </div>

      ${data.error ? html`<div class="alert bad" style="margin-bottom:16px">${icon('alert')}<div><b>A Meta recusou a consulta do perfil:</b> ${data.error}. Abra “Conexão com a Meta” para ver o que falta.</div></div>` : ''}

      <div class="grid g4" style="margin-bottom:16px">
        <div class="card kpi" style="display:flex;gap:12px;align-items:center">
          ${p?.profile_picture_url ? html`<span style="width:52px;height:52px;border-radius:50%;flex:none;background:center/cover url('${p.profile_picture_url}');box-shadow:0 0 0 2px var(--accent)"></span>` : html`<span class="ic">${icon('ig')}</span>`}
          <div style="min-width:0"><div class="eyebrow">${s.connected ? 'Conta conectada' : 'Sem conta'}</div><div class="ellipsis" style="font-weight:700;font-size:16px">${s.username ? `@${s.username}` : '—'}</div><div class="s">${p?.account_type ? (p.account_type === 'BUSINESS' ? 'Empresa' : p.account_type === 'MEDIA_CREATOR' ? 'Criador de conteúdo' : p.account_type) : s.connected ? '' : 'conecte em Conexões'}</div></div>
        </div>
        <div class="card kpi"><span class="ic">${icon('users')}</span><div class="eyebrow">Seguidores</div><div class="v">${p ? num(p.followers_count) : '—'}</div><div class="s">${p ? `segue ${num(p.follows_count)} · ${num(p.media_count)} posts` : 'precisa da conta conectada'}</div></div>
        <div class="card kpi"><span class="ic">${icon('send')}</span><div class="eyebrow">Pela plataforma</div><div class="v">${ok.length}</div><div class="s">${week} nos últimos 7 dias${fails ? ` · ${fails} falharam` : ''}</div><div class="s" style="${s.dailyLimit && s.auto24h >= s.dailyLimit * 0.8 ? 'color:var(--warn)' : ''}">${s.posts24h} nas últimas 24 h${s.dailyLimit ? ` · automáticos ${s.auto24h}/${s.dailyLimit}` : ''}${data.quota ? ` · Meta ${data.quota.used}/${data.quota.total}` : ''}</div></div>
        <div class="card kpi"><span class="ic">${icon('bolt')}</span><div class="eyebrow">Publicação automática</div><div class="v" style="font-size:20px">${s.auto ? 'Ligada' : 'Desligada'}</div><div class="s">${s.auto ? `cada post do WhatsApp vai para o ${s.mode === 'story' ? 'story' : 'feed'}` : 'liga em Conexões → Instagram'}</div></div>
      </div>

      <div class="tabs-line">${TABS.map(([id, l, ic]) => html`<button class="${tab === id ? 'on' : ''}" data-tab="${id}">${icon(ic)} ${l}</button>`)}</div>
      <div id="tab">${sections[tab]()}</div>`;

    for (const b of $$('[data-tab]', view)) b.onclick = () => ((tab = b.dataset.tab), draw(), enter());
    $('#refresh', view).onclick = (e) =>
      act(e.currentTarget, async () => {
        data = await api('/api/instagram?fresh=1');
        media = null;
        diag = null;
        draw();
        enter();
      });
    wire();
  };

  // ---- abas ----
  const sections = {
    publicados: () =>
      data.posts.length
        ? html`<div class="card"><div class="list">${data.posts.map(logRow)}</div></div>`
        : html`<div class="card">${emptyState('ig', 'Nada publicado ainda', 'Quando a plataforma publicar no Instagram (sozinha ou por você), cada post aparece aqui com a legenda usada, quem publicou e o link.')}</div>`,
    perfil: () =>
      !data.status.connected
        ? html`<div class="card">${emptyState('ig', 'Conta não conectada', 'Conecte o Instagram para ver os posts do perfil.')}</div>`
        : media === null
          ? html`<div class="card"><div class="muted">Carregando os posts do perfil…</div></div>`
          : media.error
            ? html`<div class="alert bad">${icon('alert')}<div>${media.error}</div></div>`
            : media.length
              ? html`<div class="pgrid">${media.map(mediaCard)}</div>`
              : html`<div class="card">${emptyState('image', 'Perfil sem posts', 'Ainda não há publicações nessa conta.')}</div>`,
    nova: () => composer(),
    meta: () => metaTab(),
  };

  function composer() {
    if (!data.status.connected) return html`<div class="card">${emptyState('ig', 'Conecte o Instagram primeiro', 'Depois de conectar, escolha uma oferta, ajuste a legenda e publique no feed ou no story.')}</div>`;
    return html`<div class="grid g2" style="align-items:start">
      <div class="card"><div class="card-h"><h3>1. Escolha a oferta</h3><input id="q" placeholder="Buscar…" style="max-width:200px"></div><div id="offers" class="list" style="max-height:560px;overflow-y:auto"><div class="muted">Carregando…</div></div></div>
      <div class="card" id="comp">${pick ? composeForm() : emptyState('edit', '2. Prévia e legenda', 'Escolha uma oferta ao lado para montar o post.')}</div>
    </div>`;
  }

  const composeForm = () => html`<div class="card-h"><h3>2. Prévia e legenda</h3><div class="seg"><button class="on" data-mode="feed">Feed</button><button data-mode="story">Story</button></div></div>
    <div class="grid g2" style="align-items:start">
      <div class="ig-post"><img src="${pick.image || pick.photo || ''}" alt=""><div class="cap" id="cap-pv">${pick.instagramCaption}</div></div>
      <div class="stack">
        <label class="f">Legenda (vale só para este post)<textarea id="cap" rows="12" maxlength="2200" style="font-family:var(--font)" placeholder="Escreva a legenda do post">${pick.instagramCaption}</textarea></label>
        <div class="help" id="cap-n">${pick.instagramCaption.length}/2200 · story não leva legenda</div>
        <button class="btn primary" id="publish">${icon('send')} Publicar agora</button>
        <div class="help">A imagem é a mesma do WhatsApp (card ou foto), em 1080×1080. Fica registrada em “Publicados pela plataforma”.</div>
      </div>
    </div>`;

  function metaTab() {
    const s = data.status;
    const checks = diag
      ? html`<div class="list">${diag.map((c) => html`<div class="ev ${c.ok === true ? 'ok' : c.ok === false ? 'error' : 'warn'}"><span class="ico">${icon(c.ok === true ? 'check' : c.ok === false ? 'x' : 'alert')}</span>
          <div><b>${c.title}</b><div class="small muted mono" style="overflow-wrap:anywhere">${c.detail}</div>${c.ok !== true && c.fix ? html`<div class="small" style="margin-top:4px">${c.fix}</div>` : ''}</div></div>`)}</div>`
      : html`<div class="muted">Conferindo…</div>`;
    return html`<div class="grid g2" style="align-items:start">
      <div class="card"><div class="card-h"><div><h3>Diagnóstico</h3><div class="hint">Confere na hora tudo o que a Meta exige para publicar.</div></div><button class="btn sm" id="rediag">${icon('refresh')} Conferir de novo</button></div>${checks}</div>
      <div class="card"><div class="card-h"><h3>Passo a passo na Meta</h3></div>
        <div class="steps">
          <div class="step ${s.connected && data.profile?.account_type && data.profile.account_type !== 'PERSONAL' ? 'done' : ''}"><div><b>Conta profissional</b><div class="small muted">No app do Instagram: Configurações → Tipo de conta e ferramentas → Mudar para conta profissional (Empresa ou Criador). Não precisa de Página do Facebook.</div></div></div>
          <div class="step ${s.hasApp ? 'done' : ''}"><div><b>Crie o app</b><div class="small muted">Em <a href="https://developers.facebook.com/apps" target="_blank" rel="noopener">developers.facebook.com/apps</a> → Criar app → caso de uso <b>“Gerenciar mensagens e conteúdo no Instagram”</b> (tipo Empresa).</div></div></div>
          <div class="step ${s.hasApp ? 'done' : ''}"><div><b>Copie o ID e a chave do app do Instagram</b><div class="small muted">No app: Casos de uso → Instagram → <b>API com login do Instagram</b> → “ID do app do Instagram” e “Chave secreta do app do Instagram”. Cole em Conexões → Instagram.</div></div></div>
          <div class="step"><div><b>Cadastre o endereço de retorno</b><div class="small muted">Em “Configurar login comercial do Instagram” → URIs de redirecionamento do OAuth, cole:</div>
            <div class="copy" style="margin-top:6px"><input readonly value="${data.redirectUri}"><button class="btn sm" id="copy-redir">${icon('copy')}</button></div></div></div>
          <div class="step"><div><b>Adicione a conta como testadora</b><div class="small muted">Enquanto o app está em modo de desenvolvimento: Funções do app → Funções → Testadores do Instagram → adicione o @ da conta. Aceite o convite em instagram.com → Configurações → Apps e sites → Convites de testador.</div></div></div>
          <div class="step ${s.connected ? 'done' : ''}"><div><b>Conecte</b><div class="small muted">Em Conexões → Instagram, clique em “Conectar com o Instagram” e aceite <b>todas</b> as permissões (perfil e publicação).</div></div></div>
          <div class="step ${/^https:/.test(s.publicUrl || '') ? 'done' : ''}"><div><b>Endereço público https</b><div class="small muted">O Instagram baixa a imagem do post deste endereço. Com a plataforma publicada, preencha Configurações → Plataforma → Endereço público${s.publicUrl ? html` (agora: <span class="mono">${s.publicUrl}</span>)` : ''}.</div></div></div>
        </div>
        <div class="help" style="margin-top:12px">Com só a sua conta (testadora), o app não precisa passar pela revisão da Meta. Revisão só é exigida para publicar em contas de outras pessoas.</div>
      </div>
    </div>`;
  }

  // ---- ações de cada aba ----
  async function enter() {
    if (tab === 'perfil' && data.status.connected && media === null) {
      media = await api('/api/instagram/media').catch((err) => ({ error: err.message }));
      if (tab === 'perfil') $('#tab', view).innerHTML = String(sections.perfil());
    }
    if (tab === 'meta' && !diag) {
      diag = await api('/api/instagram/diagnose').catch((err) => [{ ok: false, title: 'Diagnóstico', detail: err.message }]);
      if (tab === 'meta') {
        $('#tab', view).innerHTML = String(sections.meta());
        wire();
      }
    }
    if (tab === 'nova' && data.status.connected) loadOffers('');
  }

  let offersSeq = 0;
  async function loadOffers(q) {
    const box = $('#offers', view);
    if (!box) return;
    const seq = ++offersSeq;
    const [queued, posted] = await Promise.all([
      api(`/api/products?status=queued&pageSize=30&q=${encodeURIComponent(q)}`),
      api(`/api/products?status=posted&pageSize=30&q=${encodeURIComponent(q)}`),
    ]);
    if (seq !== offersSeq) return; // já tem uma busca mais nova
    const items = [...queued.items, ...posted.items];
    box.innerHTML = items.length
      ? String(html`${items.map((o) => html`<button class="item ${pick?.id === o.id ? 'on' : ''}" data-pick="${o.id}">
          <span class="th ${o.thumb ? '' : 'none'}" style="${thumbStyle(o.thumb)}"></span>
          <div style="min-width:0;flex:1"><div class="ellipsis"><b>${o.title}</b></div><div class="small muted row" style="gap:8px">${storeChip(o.store)} ${o.price ? brl(o.price) : ''} <span class="faint">${o.status === 'posted' ? 'postada' : 'na fila'}</span></div></div></button>`)}`)
      : String(emptyState('box', 'Nenhuma oferta', 'Nada na fila ou postado com essa busca.'));
    for (const b of $$('[data-pick]', box))
      b.onclick = async () => {
        pick = await api(`/api/preview/${b.dataset.pick}`);
        $('#comp', view).innerHTML = String(composeForm());
        for (const x of $$('[data-pick]', box)) x.classList.toggle('on', x === b);
        wireComposer();
      };
  }

  function wireComposer() {
    let mode = 'feed';
    const cap = $('#cap', view);
    for (const b of $$('[data-mode]', view))
      b.onclick = () => {
        mode = b.dataset.mode;
        for (const x of $$('[data-mode]', view)) x.classList.toggle('on', x === b);
        cap.disabled = mode === 'story';
        $('#cap-pv', view).style.display = mode === 'story' ? 'none' : '';
      };
    cap.oninput = () => {
      $('#cap-pv', view).textContent = cap.value;
      $('#cap-n', view).textContent = `${cap.value.length}/2200 · story não leva legenda`;
    };
    $('#publish', view).onclick = async (e) => {
      if (!(await confirmBox(`Publicar no ${mode === 'story' ? 'story' : 'feed'} de @${data.status.username}? Fica público na hora.`, { ok: 'Publicar' }))) return;
      await act(e.currentTarget, async () => {
        const r = await post(`/api/instagram/publish/${pick.id}`, { mode, caption: cap.value });
        data = await api('/api/instagram');
        tab = 'publicados';
        draw();
        toast(r.result?.permalink ? 'Publicado! O link está em “Publicados”.' : 'Publicado no Instagram');
      });
    };
  }

  function wire() {
    const q = $('#q', view);
    if (q) {
      let t;
      q.oninput = () => (clearTimeout(t), (t = setTimeout(() => loadOffers(q.value.trim()), 300)));
    }
    const cr = $('#copy-redir', view);
    if (cr) cr.onclick = () => copy(data.redirectUri);
    const rd = $('#rediag', view);
    if (rd)
      rd.onclick = (e) =>
        act(e.currentTarget, async () => {
          diag = null;
          await enter();
        });
    for (const b of $$('[data-cap]', view)) b.onclick = () => b.nextElementSibling.toggleAttribute('hidden');
    if (pick && $('#cap', view)) wireComposer();
  }

  draw();
  enter();
}

function logRow(p) {
  return html`<div class="ev ${p.ok ? 'ok' : 'error'}" style="align-items:flex-start">
    <span class="ico">${icon(p.ok ? (p.mode === 'story' ? 'clock' : 'ig') : 'alert')}</span>
    <div style="min-width:0;flex:1">
      <div class="row" style="gap:8px;flex-wrap:wrap"><b class="ellipsis" style="max-width:100%">${p.title || 'Oferta'}</b>${p.store ? storeChip(p.store) : ''}${p.price ? html`<span class="small">${brl(p.price)}</span>` : ''}</div>
      <div class="small muted" style="margin-top:2px">${p.ok ? (p.mode === 'story' ? 'Story' : 'Feed') : 'Falhou'} · ${p.by === 'painel' ? 'publicado por você no painel' : 'publicado sozinho depois do WhatsApp'}${p.account ? ` · @${p.account}` : ''}${p.error ? html` · <span style="color:var(--bad)">${p.error}</span>` : ''}</div>
      ${p.caption ? html`<button class="btn ghost sm" data-cap style="margin-top:6px;padding-left:0">${icon('eye')} Ver legenda usada</button><pre hidden class="small" style="white-space:pre-wrap;font-family:var(--font);background:var(--surface-2);padding:10px;border-radius:10px;margin:4px 0 0">${p.caption}</pre>` : ''}
    </div>
    <div class="stack" style="align-items:flex-end;gap:4px;flex:none">
      <time class="small faint" title="${new Date(p.at).toLocaleString('pt-BR')}">${dateTime(p.at)}</time>
      ${p.permalink ? html`<a class="btn sm" href="${p.permalink}" target="_blank" rel="noopener">${icon('ext')} Abrir</a>` : ''}
    </div>
  </div>`;
}

function mediaCard(m) {
  const img = m.media_type === 'VIDEO' ? m.thumbnail_url : m.media_url;
  return html`<a class="card prod" href="${m.permalink}" target="_blank" rel="noopener" style="color:inherit;text-decoration:none">
    <div class="img" style="${thumbStyle(img)};background-size:cover">${m.byPlatform ? html`<span class="badge ok">${icon('bolt')} Plataforma</span>` : ''}</div>
    <div class="b">
      <h4>${(m.caption || '(sem legenda)').split('\n')[0]}</h4>
      <div class="small muted row" style="gap:10px">${icon('heart')} ${num(m.like_count)} ${icon('chat')} ${num(m.comments_count)} <span class="right faint">${ago(Date.parse(m.timestamp))}</span></div>
    </div>
  </a>`;
}


