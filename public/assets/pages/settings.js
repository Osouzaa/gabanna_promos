import { api, post, html, icon, $, $$, act, formData, toast, copy, confirmBox, THEMES, getTheme, applyTheme } from '../core.js';

export async function render(view) {
  const [st, acc, cfg, al] = await Promise.all([api('/api/status'), api('/api/account'), api('/api/config'), api('/api/settings/alerts')]);
  const isAdmin = !acc.user || acc.user.role === 'admin';
  let inviteLink = null; // link de convite recém-criado (aparece uma vez)
  let team = isAdmin ? (await api('/api/users')).users : [];
  const p = st.posting;
  const f = st.filters;
  let tab = 'postagem';

  const sections = {
    postagem: () => html`<div class="card" id="s-post"><div class="card-h"><h3>Postagem</h3><button class="btn primary" data-save="post">${icon('check')} Salvar</button></div>
      <div class="stack">
        <label class="switch"><input type="checkbox" name="instant" ${p.instant ? 'checked' : ''}><span class="tr"></span>Receber e já enviar (oferta copiada sai assim que chega, na ordem de chegada)</label>
        <div class="grid g3">
          <label class="f">Espera entre ofertas no modo acima (s)<input name="instantIntervalSeconds" type="number" min="20" value="${p.instantIntervalSeconds}" placeholder="Ex.: 60"></label>
          <label class="f">Intervalo normal (min)<input name="intervalMinutes" type="number" step="0.5" min="0.4" value="${p.intervalMinutes}" placeholder="Ex.: 5"></label>
          <label class="f">Intervalo máximo (min, opcional)<input name="intervalMaxMinutes" type="number" step="0.5" min="0" value="${p.intervalMaxMinutes || ''}" placeholder="Ex.: 10"></label>
          <label class="f">Começa às (h)<input name="startHour" type="number" min="0" max="23" value="${p.startHour}" placeholder="Ex.: 8"></label>
          <label class="f">Para às (h)<input name="endHour" type="number" min="1" max="24" value="${p.endHour}" placeholder="Ex.: 22"></label>
          <label class="f">Limite por dia<input name="maxPerDay" type="number" min="1" max="1000" value="${p.maxPerDay}" placeholder="Ex.: 100"></label>
          <label class="f">Ofertas por vez<input name="batchSize" type="number" min="1" max="10" value="${p.batchSize || 1}" placeholder="Ex.: 1"></label>
        </div>
        <div class="help">O robô varia o intervalo um pouco para não parecer robótico. Ofertas agendadas saem na hora marcada, mesmo fora do horário.</div>
      </div></div>
      <div class="card" id="s-exp" style="margin-top:16px"><div class="card-h"><h3>Validade das ofertas na fila</h3><button class="btn" data-save="exp">${icon('check')} Salvar</button></div>
        <div class="grid g2"><label class="f">Copiadas de grupo vencem em (h)<input name="maxAgeHours" value="${String(st.expiry.maxAgeHours).replace('.', ',')}" placeholder="Ex.: 6"></label><label class="f">Com cupom vencem em (h)<input name="couponMaxAgeHours" value="${String(st.expiry.couponMaxAgeHours).replace('.', ',')}" placeholder="Ex.: 3"></label></div>
        <div class="help" style="margin-top:8px">Oferta vencida sai da fila sem ser anunciada: cupom e promoção relâmpago acabam rápido.</div></div>`,
    filtros: () => html`<div class="card" id="s-flt"><div class="card-h"><h3>Filtros das ofertas automáticas</h3><button class="btn primary" data-save="flt">${icon('check')} Salvar</button></div>
      <div class="stack">
        <div class="grid g2"><label class="f">Bloquear se tiver (uma por linha)<textarea name="blockWords" style="font-family:var(--font)" placeholder="Uma por linha. Ex.:&#10;usado&#10;recondicionado">${f.blockWords.join('\n')}</textarea></label>
        <label class="f">Só aceitar se tiver alguma (opcional)<textarea name="requireWords" style="font-family:var(--font)" placeholder="Uma por linha. Ex.:&#10;frete grátis">${f.requireWords.join('\n')}</textarea></label></div>
        <div class="grid g3"><label class="f">Preço mínimo (R$)<input name="minPrice" value="${f.minPrice || ''}" placeholder="Ex.: 20"></label><label class="f">Preço máximo (R$)<input name="maxPrice" value="${f.maxPrice || ''}" placeholder="Ex.: 500"></label><label class="f">Desconto mínimo (%)<input name="minDiscount" value="${f.minDiscount || ''}" placeholder="Ex.: 15"></label></div>
        <div class="row"><label class="switch"><input type="checkbox" name="onlyWithCoupon" ${f.onlyWithCoupon ? 'checked' : ''}><span class="tr"></span>Só ofertas com cupom</label>
          <label class="f right" style="min-width:260px">Prioridade fora do modo "já enviar"<select name="priority">${[['recent', 'Mais recente primeiro'], ['discount', 'Maior desconto primeiro'], ['coupon', 'Com cupom primeiro']].map(([k, l]) => html`<option value="${k}" ${f.priority === k ? 'selected' : ''}>${l}</option>`)}</select></label></div>
        <div class="help">Barradas pelos filtros ficam em Fila → Barradas, onde dá para postar mesmo assim. Ofertas que você adiciona não passam pelos filtros.</div>
      </div></div>`,
    plataforma: () => html`<div class="card" style="margin-bottom:16px"><div class="card-h"><div><h3>Aparência</h3><div class="hint">Vale para este navegador. Automático segue o tema do celular ou do computador.</div></div>
        <div class="seg">${Object.entries(THEMES).map(([k, [l, ic]]) => html`<button class="${getTheme() === k ? 'on' : ''}" data-th="${k}">${icon(ic)} ${l}</button>`)}</div></div></div>
      <div class="card" id="s-plat"><div class="card-h"><h3>Plataforma</h3><button class="btn primary" data-save="plat">${icon('check')} Salvar</button></div>
        <div class="grid g2"><label class="f">Nome<input name="name" value="${cfg.config.platform?.name || 'Gabanna Promos'}" placeholder="Ex.: Gabanna Promos"></label>
        <label class="f">Endereço público (https)<input name="publicUrl" value="${cfg.config.platform?.publicUrl || ''}" placeholder="${acc.publicUrl || 'https://promos.seudominio.com.br'}"></label></div>
        <div class="help" style="margin-top:8px">Usado nos webhooks, no login das lojas e nas imagens do Instagram. Em branco = detectado sozinho${acc.publicUrl ? ` (agora: ${acc.publicUrl})` : ''}.</div>
        <div class="grid g2" style="margin-top:14px"><label class="f">Convite do grupo do WhatsApp<input name="groupUrl" value="${cfg.config.platform?.groupUrl || ''}" placeholder="https://chat.whatsapp.com/…"></label>
        <label class="f">Perfil do Instagram<input name="instagramUrl" value="${cfg.config.platform?.instagramUrl || ''}" placeholder="https://www.instagram.com/seuperfil"></label></div>
        <div class="help" style="margin-top:8px">Aparecem como botões na <a href="/" target="_blank">página pública do site</a>. Em branco, o botão não aparece.</div></div>
      <div class="card" id="s-alr" style="margin-top:16px"><div class="card-h"><div><h3>Avisos para você</h3><div class="hint">O robô avisa quando algo para: WhatsApp caiu, Instagram sem login, fila vazia, banco com erro.</div></div><div class="row" style="gap:8px"><button class="btn" data-act="alert-test" ${al.hasWebhook ? '' : 'disabled'}>${icon('bolt')} Testar</button><button class="btn primary" data-save="alr">${icon('check')} Salvar</button></div></div>
        <label class="switch"><input type="checkbox" name="enabled" ${al.enabled ? 'checked' : ''}><span class="tr"></span>Avisos ligados</label>
        <div class="grid g2" style="margin-top:12px"><label class="f">Seu WhatsApp (opcional)<input name="to" value="${al.to}" placeholder="11 91234-5678" inputmode="tel"></label>
        <label class="f">Avisar se o WhatsApp ficar fora por (min)<input name="whatsappDownMinutes" type="number" min="1" max="120" value="${al.whatsappDownMinutes}" placeholder="Ex.: 5"></label></div>
        <label class="f" style="margin-top:12px">Endereço de aviso (Discord, Telegram, Slack ou ntfy)<input name="webhookUrl" value="" placeholder="${al.hasWebhook ? `Salvo (${al.webhookHost}). Cole outro para trocar.` : 'https://discord.com/api/webhooks/…'}" autocomplete="off"></label>
        ${al.hasWebhook ? html`<label class="switch" style="margin-top:8px"><input type="checkbox" name="clearWebhook"><span class="tr"></span>Remover o endereço de aviso salvo</label>` : ''}
        <div class="help" style="margin-top:8px">O WhatsApp só avisa enquanto está conectado. Por isso, para saber que <b>ele caiu</b>, configure também o endereço de aviso: no Discord, crie um webhook no canal (Editar canal → Integrações); no Telegram use <span class="mono">https://api.telegram.org/bot&lt;token&gt;/sendMessage?chat_id=&lt;id&gt;</span>; no ntfy, o endereço do seu tópico.</div></div>
      <div class="card" style="margin-top:16px"><div class="card-h"><h3>Banco de dados</h3><span class="badge ${acc.db.failures ? 'warn' : 'ok'}">${acc.db.kind === 'postgres' ? 'PostgreSQL' : 'SQLite local'}</span></div>
        <dl class="kv"><dt>Gravações</dt><dd>${acc.db.writes} desde que ligou${acc.db.failures ? ` · ${acc.db.failures} falhas` : ''}</dd>${acc.db.lastError ? html`<dt>Último erro</dt><dd style="color:var(--bad)">${acc.db.lastError.message}</dd>` : ''}<dt>Versão</dt><dd>${acc.version}</dd></dl>
        ${acc.db.kind !== 'postgres' ? html`<div class="help" style="margin-top:10px">Na hospedagem, defina <span class="mono">DATABASE_URL</span> com o Postgres e tudo (configuração, fila, histórico, sessão do WhatsApp) passa a ficar lá.</div>` : ''}</div>
      ${isAdmin ? html`<div class="card" id="s-team" style="margin-top:16px"><div class="card-h"><div><h3>Equipe</h3><div class="hint">Só você cria acessos: cadastre o e-mail da pessoa e mande o link que aparece. Ela escolhe a própria senha, ninguém usa senha padrão. Administrador faz tudo; operador cuida da fila, aprovações, grupos e mensagens; leitor só olha.</div></div></div>
        ${team.length ? html`<table class="tbl"><thead><tr><th>Acesso</th><th>Papel</th><th></th></tr></thead><tbody>${team.map((u) => html`<tr data-uid="${u.id}"><td><b>${u.name}</b> ${u.pending ? html`<span class="badge warn">convite pendente</span>` : ''}<div class="faint small">desde ${new Date(u.createdAt).toLocaleDateString('pt-BR')}</div></td>
          <td><select data-role-of="${u.id}">${Object.entries(acc.roles).map(([k, l]) => html`<option value="${k}" ${u.role === k ? 'selected' : ''}>${l}</option>`)}</select></td>
          <td style="text-align:right"><button class="btn sm" data-reset="${u.id}">${icon('key')} ${u.pending ? 'Novo link' : 'Redefinir senha'}</button> <button class="btn sm danger" data-del="${u.id}">${icon('trash')} Remover</button></td></tr>`)}</tbody></table>` : html`<div class="muted small">Só você (administrador) acessa por enquanto.</div>`}
        ${inviteLink ? html`<div class="alert info" style="margin-top:14px">${icon('info')}<div style="flex:1"><b>Link de acesso de ${inviteLink.name}</b> (vale 7 dias e funciona uma vez). Envie para a pessoa, que escolhe a própria senha. Ele não aparece de novo.<div class="copy" style="margin-top:8px"><input readonly id="inv-url" value="${inviteLink.url}"><button class="btn sm" data-copy="inv-url">${icon('copy')}</button></div></div></div>` : ''}
        <div class="grid g3" style="margin-top:14px;align-items:end"><label class="f">E-mail da pessoa<input name="name" form="team-add" type="email" placeholder="maria@email.com" autocomplete="off" id="t-name"></label>
          <label class="f">Papel<select id="t-role">${Object.entries(acc.roles).map(([k, l]) => html`<option value="${k}" ${k === 'operador' ? 'selected' : ''}>${l}</option>`)}</select></label></div>
        <div class="row" style="margin-top:10px"><button class="btn" data-act="team-add">${icon('plus')} Criar acesso e gerar link</button></div></div>` : ''}
      <div class="card" id="s-pass" style="margin-top:16px"><div class="card-h"><div><h3>Minha senha</h3><div class="hint">Você entrou como <b>${acc.user?.name || ''}</b>. A sua senha é só sua: ninguém, nem o administrador, consegue ver.</div></div></div>
        <div class="grid g3"><label class="f">Senha atual<input type="password" name="current" autocomplete="current-password" placeholder="Digite a senha de hoje"></label><label class="f">Senha nova (8+ caracteres)<input type="password" name="next" autocomplete="new-password" placeholder="Crie a senha nova"></label><label class="f">Repita<input type="password" name="again" autocomplete="new-password" placeholder="Digite a senha nova de novo"></label></div>
        <div class="row" style="margin-top:10px"><button class="btn" data-save="pass">${icon('key')} Trocar senha</button></div></div>`,
    avancado: () => html`<div class="card" id="s-bkp"><div class="card-h"><div><h3>Backup e migração</h3><div class="hint">Leve tudo do seu PC para a hospedagem (ou guarde uma cópia): configuração com as chaves, ofertas, histórico e logins das lojas.</div></div></div>
        <div class="row" style="gap:10px;flex-wrap:wrap"><a class="btn" href="/api/backup" download>${icon('down')} Baixar backup</a><label class="btn" style="cursor:pointer">${icon('up')} Restaurar de um arquivo<input type="file" id="bkp-file" accept="application/json,.json" hidden></label><button class="btn" data-act="restart">${icon('refresh')} Reiniciar a plataforma</button></div>
        <div class="muted small" style="margin-top:10px">O arquivo tem suas chaves e tokens: guarde com cuidado. A sessão do WhatsApp e a senha do painel <b>não</b> entram: no servidor novo, leia o QR de novo e crie a senha por lá.</div></div>
      <div class="card" id="s-adv" style="margin-top:16px"><div class="card-h"><div><h3>Configuração completa (JSON)</h3><div class="hint">Para quem sabe o que está fazendo. Segredos aparecem mascarados e continuam iguais.</div></div><button class="btn primary" data-save="adv">${icon('check')} Salvar JSON</button></div>
        <textarea id="json" spellcheck="false" style="min-height:520px">${JSON.stringify(cfg.config, null, 2)}</textarea></div>
      <div class="card" style="margin-top:16px"><div class="card-h"><h3>Ferramentas do painel clássico</h3><a class="btn" href="/classico">${icon('ext')} Abrir painel clássico</a></div>
        <div class="muted small">Regras de cupom, cupons encontrados, copiar só de pessoas específicas, controle pelo WhatsApp e “testar mensagem” continuam no painel clássico.</div></div>`,
  };

  const draw = () => {
    view.innerHTML = html`
      <div class="topbar"><div><h1>Configurações</h1><div class="sub">Tudo fica salvo no banco de dados e vale na hora, sem reiniciar.</div></div></div>
      <div class="tabs-line">${[['postagem', 'Postagem', 'clock'], ['filtros', 'Filtros', 'shield'], ['plataforma', 'Plataforma e conta', 'db'], ['avancado', 'Avançado', 'gear']].map(([id, l, ic]) => html`<button class="${tab === id ? 'on' : ''}" data-tab="${id}">${icon(ic)} ${l}</button>`)}</div>
      ${sections[tab]()}`;
    for (const b of $$('[data-tab]', view)) b.onclick = () => ((tab = b.dataset.tab), draw());
    for (const b of $$('[data-save]', view)) b.onclick = () => save(b);
    for (const b of $$('[data-copy]', view)) b.onclick = () => copy($(`#${b.dataset.copy}`, view).value);
    const tAdd = $('[data-act="team-add"]', view);
    if (tAdd)
      tAdd.onclick = () => act(tAdd, async () => {
        const r = await post('/api/users', { name: $('#t-name', view).value, role: $('#t-role', view).value });
        team = (await api('/api/users')).users;
        inviteLink = { name: r.user.name, url: `${location.origin}/login?convite=${r.user.inviteToken}` };
        return r;
      }, 'Acesso criado: envie o link para a pessoa').then((r) => r && draw());
    for (const sel of $$('[data-role-of]', view))
      sel.onchange = () => act(sel, () => api(`/api/users/${sel.dataset.roleOf}`, { method: 'PATCH', body: { role: sel.value } }), 'Papel alterado').then(async (r) => ((team = (await api('/api/users')).users), r || draw()));
    for (const b of $$('[data-reset]', view))
      b.onclick = async () => {
        if (!(await confirmBox('Gerar um link novo? A senha atual dessa pessoa deixa de valer e ela é desconectada: só volta a entrar criando outra senha pelo link.', { ok: 'Gerar link' }))) return;
        act(b, async () => {
          const r = await api(`/api/users/${b.dataset.reset}`, { method: 'PATCH', body: { reinvite: true } });
          team = (await api('/api/users')).users;
          inviteLink = { name: r.user.name, url: `${location.origin}/login?convite=${r.user.inviteToken}` };
          return r;
        }, 'Link novo gerado').then((r) => r && draw());
      };
    for (const b of $$('[data-del]', view))
      b.onclick = async () => {
        if (!(await confirmBox('Remover esta pessoa? Ela é desconectada na hora.', { ok: 'Remover', danger: true }))) return;
        act(b, () => api(`/api/users/${b.dataset.del}`, { method: 'DELETE' }), 'Pessoa removida').then(async (r) => r && ((team = (await api('/api/users')).users), draw()));
      };
    const alt = $('[data-act="alert-test"]', view);
    if (alt) alt.onclick = () => act(alt, () => post('/api/alerts/test', {}), 'Aviso de teste enviado');
    const rst = $('[data-act="restart"]', view);
    if (rst)
      rst.onclick = async () => {
        if (!(await confirmBox('Reiniciar a plataforma agora? Na hospedagem ela volta sozinha em poucos segundos; no seu PC é preciso rodar npm start de novo.', { ok: 'Reiniciar', danger: true }))) return;
        await act(rst, () => post('/api/system/restart', {}), 'Reiniciando… a página volta sozinha');
        const back = setInterval(() => fetch('/health').then((r) => r.ok && (clearInterval(back), location.reload())).catch(() => {}), 3000);
      };
    const bf = $('#bkp-file', view);
    if (bf)
      bf.onchange = async () => {
        const file = bf.files[0];
        bf.value = '';
        if (!file) return;
        let backup;
        try {
          backup = JSON.parse(await file.text());
        } catch {
          return toast('Esse arquivo não é um JSON válido', 'err');
        }
        const chk = await act(null, () => post('/api/backup/restore', { backup, check: true }));
        if (!chk) return;
        const when = chk.exportedAt ? new Date(chk.exportedAt).toLocaleString('pt-BR') : 'data desconhecida';
        if (!(await confirmBox(`Restaurar o backup de ${when}? Entram ${chk.offers} ofertas, ${chk.events} eventos e ${chk.kv} configurações. O que tiver o mesmo nome aqui é substituído, inclusive suas chaves e a configuração dos grupos.`, { ok: 'Restaurar', danger: true }))) return;
        const r = await act(null, () => post('/api/backup/restore', { backup }), 'Backup restaurado');
        if (r) toast('Reinicie a plataforma para aplicar tudo (botão ao lado).');
      };
    for (const b of $$('[data-th]', view))
      b.onclick = () => {
        applyTheme(b.dataset.th);
        for (const x of $$('[data-th]', view)) x.classList.toggle('on', x === b);
      };
  };

  async function save(b) {
    const k = b.dataset.save;
    const data = (id) => formData($(id, view));
    if (k === 'post') {
      const d = data('#s-post');
      return act(b, async () => {
        const r = await post('/api/posting', { ...d, intervalSeconds: Math.round(Number(String(d.intervalMinutes).replace(',', '.')) * 60), intervalMaxSeconds: d.intervalMaxMinutes ? Math.round(Number(String(d.intervalMaxMinutes).replace(',', '.')) * 60) : '' });
        Object.assign(p, r.posting);
      }, 'Postagem salva');
    }
    if (k === 'exp') return act(b, () => post('/api/expiry', data('#s-exp')), (r) => `Validade salva${r.removed ? ` · ${r.removed} vencida(s) saíram da fila` : ''}`);
    if (k === 'flt') {
      const d = data('#s-flt');
      return act(b, async () => Object.assign(f, (await post('/api/filters', { ...d, blockWords: d.blockWords, requireWords: d.requireWords })).filters), 'Filtros salvos');
    }
    if (k === 'alr') return act(b, async () => Object.assign(al, await post('/api/settings/alerts', data('#s-alr'))), 'Avisos salvos').then((r) => r && draw());
    if (k === 'plat') return act(b, () => post('/api/settings/platform', data('#s-plat')), 'Salvo');
    if (k === 'pass') {
      const d = data('#s-pass');
      if (d.next !== d.again) return toast('As senhas novas não são iguais', 'err');
      return act(b, () => post('/api/account/password', d), 'Senha salva. Entre de novo.').then((r) => r && setTimeout(() => (location.href = '/login'), 1200));
    }
    if (k === 'adv') {
      let next;
      try {
        next = JSON.parse($('#json', view).value);
      } catch (err) {
        return toast(`JSON inválido: ${err.message}`, 'err');
      }
      if (!(await confirmBox('Salvar a configuração inteira? Um valor errado pode parar o robô.', { ok: 'Salvar' }))) return;
      return act(b, () => api('/api/config', { method: 'PUT', body: { config: next } }), 'Configuração salva');
    }
  }
  draw();
}
