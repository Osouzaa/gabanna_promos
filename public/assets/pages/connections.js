import { api, post, del, html, raw, icon, $, $$, act, toast, formData, copy, confirmBox, dateTime, ago, inT } from '../core.js';
import { refreshOverview } from '../app.js';

const HEALTH = { ok: ['ok', 'Conectado'], warn: ['warn', 'Atenção'], off: ['', 'Não conectado'] };
const head = (logo, name, desc, health) => html`<div class="conn-h">${logo}<div style="flex:1;min-width:0"><h3>${name}</h3><div class="small muted">${desc}</div></div><span class="badge ${HEALTH[health][0]}"><span class="dot ${HEALTH[health][0]}"></span>${HEALTH[health][1]}</span></div>`;
const logo = (bg, fg, content) => html`<div class="logo" style="background:${bg};color:${fg}">${content}</div>`;
const copyField = (value, id) => html`<div class="copy"><input readonly value="${value}" id="${id}"><button class="btn sm" data-copy="${id}">${icon('copy')}</button></div>`;

export async function render(view) {
  let c = null;
  let stores = null;
  let qrTimer = null;
  let al = null;
  const opened = new Map(); // id do cartão → aberto? (guarda o que você abriu ou fechou)

  const whatsapp = () => {
    const w = c.whatsapp;
    return html`<div class="card conn" id="c-wa">
      ${head(logo('#25d366', '#062e16', icon('wa')), 'WhatsApp', 'O número do robô que posta e copia ofertas', w.health)}
      ${w.qr
        ? html`<div class="grid g2" style="align-items:center"><div class="qr"><img src="${w.qr}" alt="QR Code para conectar o WhatsApp"></div>
            <div class="steps"><div class="step"><div>Abra o WhatsApp no celular <b>do número do robô</b></div></div><div class="step"><div>Toque em <b>⋮ → Aparelhos conectados → Conectar aparelho</b></div></div><div class="step"><div>Aponte a câmera para o código. Ele se renova sozinho.</div></div></div></div>`
        : w.status === 'conectado'
          ? html`<dl class="kv"><dt>Número</dt><dd>+${w.account}</dd><dt>Grupos</dt><dd>${w.groups} destino · ${w.sources} fonte</dd></dl>`
          : html`<div class="alert info">${icon('info')}<div>Status: <b>${w.status}</b>. O QR Code aparece aqui em alguns segundos.</div></div>`}
      ${al ? (al.enabled && al.hasWebhook
        ? html`<div class="alert info">${icon('info')}<div>Se cair, você é avisado em ${al.whatsappDownMinutes} min por <b>${al.webhookHost}</b>.</div></div>`
        : html`<div class="alert warn">${icon('alert')}<div>Se o WhatsApp cair, <b>você não será avisado</b>. <a href="#/configuracoes">Configurar aviso</a></div></div>`) : ''}
      <div class="row"><button class="btn" data-wa="reconnect">${icon('refresh')} Reconectar</button><button class="btn bad" data-wa="reset">${icon('logout')} Desconectar e gerar QR novo</button>
        <a class="btn ghost right" href="#/grupos">${icon('users')} Grupos</a></div>
    </div>`;
  };

  const ml = () => {
    const m = c.mercadolivre;
    const o = m.oauth;
    const g = m.gerador;
    return html`<div class="card conn" id="c-ml">
      ${head(logo('#ffe600', '#2d3277', 'ML'), 'Mercado Livre', 'Login oficial da conta e links meli.la de afiliado', m.health)}
      <div class="steps">
        <div class="step ${o.connected ? 'done' : ''}"><div class="stack" style="gap:8px">
          <b>Conta do Mercado Livre</b>
          ${o.connected
            ? html`<div class="row"><span class="badge ok">${icon('check')} ${o.nickname || 'conectada'}</span><span class="faint small">login renova sozinho</span><button class="btn sm ghost right" data-ml="logout">Desconectar</button></div>`
            : o.hasApp
              ? html`<div class="row"><a class="btn primary" href="/oauth/mercadolivre/start">${icon('ext')} Conectar com Mercado Livre</a><button class="btn sm ghost" data-ml="editapp">Trocar app</button></div>`
              : ''}
          <div class="stack" id="ml-app" ${o.hasApp ? 'hidden' : ''} style="gap:8px">
            <div class="help">Crie um app grátis em <a href="https://developers.mercadolivre.com.br/devcenter" target="_blank" rel="noopener">developers.mercadolivre.com.br</a> e cadastre esta URL de redirecionamento:</div>
            ${copyField(c.redirectUris.mercadolivre, 'ml-redir')}
            <div class="grid g2"><input name="clientId" placeholder="Client ID (App ID)" value="${o.clientId}"><input name="clientSecret" type="password" placeholder="Client Secret"></div>
            <button class="btn" data-ml="saveapp">${icon('check')} Salvar app</button>
          </div>
        </div></div>
        <div class="step ${g.configured && g.ok !== false ? 'done' : ''}"><div class="stack" style="gap:8px">
          <b>Gerador de links oficial (meli.la com “Indicado por”)</b>
          ${g.configured
            ? html`<dl class="kv"><dt>Conta</dt><dd>${g.account || '—'}</dd><dt>Etiqueta</dt><dd>${g.tag || '—'}</dd><dt>Gerados</dt><dd>${g.generated} nesta sessão${g.fallbacks ? ` · ${g.fallbacks} saíram com link padrão` : ''}</dd>${g.error ? html`<dt>Aviso</dt><dd style="color:var(--warn)">${g.error}</dd>` : ''}</dl>`
            : html`<div class="alert warn">${icon('alert')}<div>Sem o gerador, as ofertas do ML saem com o link padrão (com a sua identificação, mas sem “Indicado por”). Sem identificação, elas vão para Barradas.</div></div>`}
          <details ${g.configured ? '' : 'open'}><summary class="small" style="cursor:pointer;color:var(--accent-2)">${g.configured ? 'Atualizar a sessão' : 'Como conectar (2 minutos)'}</summary>
            <div class="steps" style="margin:10px 0">
              <div class="step"><div class="small">Entre no <a href="https://www.mercadolivre.com.br/afiliados/linkbuilder" target="_blank" rel="noopener">Gerador de links do portal de afiliados</a> com a conta que recebe a comissão.</div></div>
              <div class="step"><div class="small">Aperte <b>F12 → Rede</b>, filtro <b>Fetch/XHR</b>, e gere um link qualquer.</div></div>
              <div class="step"><div class="small">Botão direito em <b>createLink → Copiar → Copiar como cURL (bash)</b> e cole abaixo.</div></div>
            </div>
            <textarea name="curl" placeholder="curl 'https://www.mercadolivre.com.br/affiliate-program/api/v2/affiliates/linkbuilder/createLink' ..." style="min-height:90px"></textarea>
            <div class="row" style="margin-top:8px"><button class="btn" data-ml="curl">${icon('key')} Salvar sessão</button><span class="help">O login fica só no servidor e nunca volta para a página.</span></div>
          </details>
        </div></div>
        <div class="step ${m.accountTag ? 'done' : ''}"><div class="stack" style="gap:8px">
          <b>Etiqueta de afiliado</b>
          <div class="row" style="flex-wrap:nowrap"><input name="accountTag" value="${m.accountTag}" placeholder="ex.: gabannapromo"><button class="btn" data-ml="tag">Salvar</button></div>
          <div class="help">Todos os links são gerados com essa etiqueta, e cada link é conferido antes de postar.</div>
        </div></div>
      </div>
    </div>`;
  };

  const shopee = () => {
    const s = c.shopee;
    return html`<div class="card conn" id="c-sh">
      ${head(logo('#ee4d2d', '#fff', 'S'), 'Shopee', 'API de afiliados: links curtos e busca automática de ofertas', s.health)}
      <div class="help">Pegue o App ID e o Secret em <a href="https://affiliate.shopee.com.br/open_api" target="_blank" rel="noopener">affiliate.shopee.com.br → Open API</a>.</div>
      <div class="grid g2"><label class="f">App ID<input name="appId" value="${s.appId}" inputmode="numeric" placeholder="Ex.: 18123456789"></label><label class="f">Secret<input name="secret" type="password" placeholder="${s.hasSecret ? '•••••••• (salvo)' : 'cole aqui'}"></label></div>
      <label class="switch"><input type="checkbox" name="enabled" ${s.searching ? 'checked' : ''}><span class="tr"></span>Buscar ofertas sozinho pelas palavras abaixo</label>
      <label class="f">Palavras de busca (uma por linha)<textarea name="keywords" style="min-height:80px;font-family:var(--font)" placeholder="Uma por linha. Ex.:&#10;fone bluetooth&#10;air fryer">${s.keywords.join('\n')}</textarea></label>
      <details><summary class="small muted" style="cursor:pointer">Filtros da busca</summary><div class="grid g3" style="margin-top:10px">
        <label class="f">Desconto mín. (%)<input name="minDiscount" value="${stores.shopee.minDiscount}" placeholder="Ex.: 20"></label>
        <label class="f">Comissão mín. (%)<input name="minCommissionPct" value="${stores.shopee.minCommissionPct}" placeholder="Ex.: 5"></label>
        <label class="f">Vendas mín.<input name="minSales" value="${stores.shopee.minSales}" placeholder="Ex.: 50"></label>
        <label class="f">Nota mín.<input name="minRating" value="${stores.shopee.minRating}" placeholder="Ex.: 4,5"></label>
        <label class="f">Buscar a cada (min)<input name="searchEveryMinutes" value="${stores.shopee.searchEveryMinutes}" placeholder="Ex.: 60"></label></div></details>
      ${stores.shopee.test ? html`<div class="alert ${stores.shopee.test.ok ? 'info' : 'bad'}">${icon(stores.shopee.test.ok ? 'check' : 'alert')}<div>${stores.shopee.test.ok ? `Credenciais testadas ${ago(stores.shopee.test.at)}: funcionando.` : `Teste falhou: ${stores.shopee.test.error}`}</div></div>` : ''}
      <div class="row"><button class="btn primary" data-sh="save">${icon('check')} Salvar e testar</button></div>
    </div>`;
  };

  const amazon = () => html`<div class="card conn" id="c-am">
    ${head(logo('#131921', '#ff9900', 'a'), 'Amazon', 'Associados Amazon: sua tag em todos os links', c.amazon.health)}
    <label class="f">Tag de associado<div class="row" style="flex-wrap:nowrap"><input name="tag" value="${c.amazon.tag}" placeholder="seunome-20"><button class="btn primary" data-am="save">Salvar</button></div></label>
    <div class="help">Qualquer link da Amazon (até os de outros afiliados e os amzn.to) vira o seu com essa tag.</div>
  </div>`;

  const magalu = () => html`<div class="card conn" id="c-mg">
    ${head(logo('#0086ff', '#fff', 'M'), 'Magazine Luiza', 'Parceiro Magalu: links da sua loja magazinevoce', c.magalu.health)}
    <label class="f">Sua loja Parceiro Magalu<div class="row" style="flex-wrap:nowrap"><input name="store" value="${c.magalu.store}" placeholder="magazinesualoja (ou o link da sua loja)"><button class="btn primary" data-mg="save">Salvar</button></div></label>
    ${c.magalu.sample ? html`<div class="help">Exemplo: <span class="mono">${c.magalu.sample}</span></div>` : html`<div class="help">Cadastre-se em <a href="https://www.magazinevoce.com.br" target="_blank" rel="noopener">magazinevoce.com.br</a>. Links da Magalu (e de outros parceiros) viram links da sua loja.</div>`}
    <div class="row" style="flex-wrap:nowrap"><input name="test" placeholder="Cole um link da Magalu para testar"><button class="btn" data-mg="test">Testar</button></div>
    <div id="mg-out" class="help mono"></div>
  </div>`;

  const instagram = () => {
    const i = c.instagram;
    return html`<div class="card conn" id="c-ig">
      ${head(logo('linear-gradient(45deg,#f9ce34,#ee2a7b 55%,#6228d7)', '#fff', icon('ig')), 'Instagram', 'Publica as ofertas no feed ou nos stories pela API oficial', i.health)}
      ${!i.publicUrl || !/^https:/.test(i.publicUrl) ? html`<div class="alert warn">${icon('alert')}<div>O Instagram baixa a imagem do post por um endereço público <b>https</b>. Funciona depois de publicar a plataforma (Render, Railway...). No PC dá para conectar, mas não publicar.</div></div>` : ''}
      ${i.connected
        ? html`<div class="row"><span class="badge ok">${icon('check')} @${i.username}</span><span class="faint small">token vale até ${dateTime(i.expiresAt)} (renova sozinho)</span><button class="btn sm ghost right" data-ig="logout">Desconectar</button></div>
          <div class="grid g2">
            <label class="switch"><input type="checkbox" name="auto" ${i.auto ? 'checked' : ''}><span class="tr"></span>Publicar sozinho cada oferta postada no WhatsApp</label>
            <label class="f" style="max-width:260px">Limite de posts automáticos em 24 h<input name="dailyLimit" type="number" min="0" max="100" value="${i.dailyLimit ?? 20}" placeholder="Ex.: 20"><span class="help">0 = sem limite. Passou disso, a oferta sai só no WhatsApp.</span></label>
            <div class="seg">${[['feed', 'Feed'], ['story', 'Stories']].map(([id, l]) => html`<label style="display:contents"><input type="radio" name="mode" value="${id}" ${i.mode === id ? 'checked' : ''} hidden><button type="button" class="${i.mode === id ? 'on' : ''}" data-mode="${id}">${l}</button></label>`)}</div>
          </div>
          <label class="f">Legenda (feed)<textarea name="caption" style="min-height:130px" placeholder="${i.defaultCaption}">${i.caption}</textarea></label>
          <div class="help">Mesmas variáveis do modelo do post. Links não são clicáveis na legenda do Instagram: chame para o link na bio.</div>
          <div class="row"><button class="btn primary" data-ig="settings">${icon('check')} Salvar</button>${i.last ? html`<span class="small ${i.last.ok ? 'muted' : ''}" style="${i.last.ok ? '' : 'color:var(--bad)'}">Último: ${i.last.ok ? `publicado ${ago(i.last.at)}` : i.last.error}</span>` : ''}</div>`
        : html`<div class="stack" style="gap:8px">
          ${i.hasApp ? html`<div class="row"><a class="btn primary" href="/oauth/instagram/start">${icon('ig')} Conectar com Instagram</a><button class="btn sm ghost" data-ig="editapp">Trocar app</button></div>` : ''}
          <div class="stack" id="ig-app" ${i.hasApp ? 'hidden' : ''} style="gap:8px">
            <div class="help">Precisa de conta <b>Profissional</b> (Criador ou Empresa). Em <a href="https://developers.facebook.com/apps" target="_blank" rel="noopener">developers.facebook.com</a>: crie um app → adicione <b>Instagram → API com login do Instagram</b> → cadastre esta URL de redirecionamento:</div>
            ${copyField(c.redirectUris.instagram, 'ig-redir')}
            <div class="grid g2"><input name="appId" placeholder="ID do app do Instagram" value="${i.appId}"><input name="appSecret" type="password" placeholder="Chave secreta do app"></div>
            <button class="btn" data-ig="saveapp">${icon('check')} Salvar app</button>
          </div>
          <details><summary class="small muted" style="cursor:pointer">Ou cole um token de acesso</summary><div class="row" style="flex-wrap:nowrap;margin-top:8px"><input name="token" type="password" placeholder="IGAA..."><button class="btn" data-ig="token">Conectar</button></div></details>
        </div>`}
    </div>`;
  };

  const draw = () => {
    view.innerHTML = html`
      <div class="topbar"><div><h1>Conexões</h1><div class="sub">Suas contas de afiliado, o WhatsApp e o Instagram num lugar só.</div></div>
        <div class="actions"><a class="btn" href="#/webhooks">${icon('hook')} Webhooks</a></div></div>
      <div class="grid g2" style="align-items:start">
        <div class="stack" style="gap:16px">${whatsapp()}${ml()}</div>
        <div class="stack" style="gap:16px">${instagram()}${shopee()}${amazon()}${magalu()}</div>
      </div>`;
    wire();
    for (const el of $$('.conn', view)) fold(el);
  };

  // Cada cartão vira uma linha com o nome e o estado; clique para abrir os detalhes.
  // De início ficam abertos só os que precisam de atenção (não conectados).
  function fold(el) {
    if (!el.querySelector('.conn-b')) {
      const h = el.querySelector('.conn-h');
      const b = document.createElement('div');
      b.className = 'conn-b';
      while (h.nextSibling) b.appendChild(h.nextSibling);
      el.appendChild(b);
      h.insertAdjacentHTML('beforeend', '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>');
      h.onclick = () => {
        el.classList.toggle('fold');
        opened.set(el.id, !el.classList.contains('fold'));
      };
    }
    const needsCare = !!el.querySelector('.conn-h .badge:not(.ok)');
    el.classList.toggle('fold', !(opened.has(el.id) ? opened.get(el.id) : needsCare));
  }

  const card = (id) => $(id, view);
  function wireWa() {
    for (const b of $$('[data-wa]', view)) b.onclick = async () => {
      if (b.dataset.wa === 'reset' && !(await confirmBox('Desconectar o WhatsApp do robô e gerar um QR Code novo? Você vai precisar ler o código de novo.', { ok: 'Desconectar', danger: true }))) return;
      act(b, () => post(`/api/whatsapp/${b.dataset.wa}`), 'Feito: o QR aparece em alguns segundos').then(() => {
        c.whatsapp = { ...c.whatsapp, status: 'reconectando', qr: null };
        pollWa();
      });
    };
  }
  function wire() {
    for (const b of $$('[data-copy]', view)) b.onclick = () => copy($(`#${b.dataset.copy}`, view).value);
    wireWa();
    for (const b of $$('[data-ml]', view)) b.onclick = async () => {
      const f = formData(card('#c-ml'));
      const a = b.dataset.ml;
      if (a === 'editapp') return ($('#ml-app', view).hidden = false);
      if (a === 'saveapp') return act(b, () => post('/api/connections/mercadolivre/app', f), 'App salvo: agora clique em Conectar').then((r) => r && load());
      if (a === 'logout') return (await confirmBox('Desconectar a conta do Mercado Livre?', { ok: 'Desconectar', danger: true })) && act(b, () => del('/api/connections/mercadolivre/oauth'), 'Desconectado').then(load);
      if (a === 'curl') return act(b, () => post('/api/connections/mercadolivre/gerador', { curl: f.curl }), (r) => `Gerador conectado: ${r.gerador.account || 'conta ok'}`).then((r) => r && load());
      if (a === 'tag') return act(b, () => post('/api/connections/mercadolivre/settings', { accountTag: f.accountTag }), 'Etiqueta salva').then(load);
    };
    $('[data-sh]', view).onclick = (e) => {
      const f = formData(card('#c-sh'));
      act(e.currentTarget, async () => {
        const r = await post('/api/stores/shopee', { ...f, keywords: f.keywords.split('\n').map((k) => k.trim()).filter(Boolean), test: true });
        stores = r;
        if (r.shopee.test && !r.shopee.test.ok) throw new Error(`Salvo, mas o teste falhou: ${r.shopee.test.error}`);
        return r;
      }, 'Shopee conectada').then(load);
    };
    $('[data-am]', view).onclick = (e) => act(e.currentTarget, () => post('/api/stores/amazon', formData(card('#c-am'))), 'Tag da Amazon salva').then(load);
    for (const b of $$('[data-mg]', view)) b.onclick = () => {
      const f = formData(card('#c-mg'));
      if (b.dataset.mg === 'save') return act(b, () => post('/api/connections/magalu', { store: f.store }), 'Loja Magalu salva').then(load);
      act(b, async () => {
        const r = await post('/api/connections/magalu/test', { url: f.test });
        $('#mg-out', view).textContent = `✓ ${r.link}`;
      });
    };
    for (const b of $$('[data-mode]', view)) b.onclick = () => {
      for (const x of $$('[data-mode]', view)) x.classList.toggle('on', x === b);
      $(`input[name=mode][value=${b.dataset.mode}]`, view).checked = true;
    };
    for (const b of $$('[data-ig]', view)) b.onclick = async () => {
      const f = formData(card('#c-ig'));
      const a = b.dataset.ig;
      if (a === 'editapp') return ($('#ig-app', view).hidden = false);
      if (a === 'saveapp') return act(b, () => post('/api/connections/instagram/app', f), 'App salvo: agora clique em Conectar').then((r) => r && load());
      if (a === 'token') return act(b, () => post('/api/connections/instagram/token', { token: f.token }), (r) => `Conectado: @${r.instagram.username}`).then((r) => r && load());
      if (a === 'settings') return act(b, () => post('/api/connections/instagram/settings', f), 'Instagram salvo').then(load);
      if (a === 'logout') return (await confirmBox('Desconectar o Instagram?', { ok: 'Desconectar', danger: true })) && act(b, () => del('/api/connections/instagram'), 'Desconectado').then(load);
    };
  }

  async function load() {
    [c, stores, al] = await Promise.all([api('/api/connections'), api('/api/stores'), api('/api/settings/alerts').catch(() => null)]);
    draw();
    refreshOverview();
    pollWa();
  }

  // esperando o QR: atualiza só o cartão do WhatsApp (não apaga o que você digita nos outros)
  function pollWa() {
    clearTimeout(qrTimer);
    if (c.whatsapp.status === 'conectado') return;
    qrTimer = setTimeout(async () => {
      const el = $('#c-wa', view);
      if (!el) return;
      const n = await api('/api/connections').catch(() => null);
      if (n && (n.whatsapp.qr !== c.whatsapp.qr || n.whatsapp.status !== c.whatsapp.status)) {
        c.whatsapp = n.whatsapp;
        el.outerHTML = String(whatsapp());
        wireWa();
        fold($('#c-wa', view));
        if (n.whatsapp.status === 'conectado') {
          toast('WhatsApp conectado!');
          refreshOverview();
        }
      }
      pollWa();
    }, 3000);
  }
  await load();
  return () => clearTimeout(qrTimer);
}

export { raw, inT };
