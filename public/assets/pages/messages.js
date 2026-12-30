import { api, post, html, icon, $, $$, act, formData, storeChip, phone } from '../core.js';
import { VARS } from './groups.js';

const BLOCKS = [
  ['preco_de', 'Preço antigo (De:)'], ['desconto', '% de desconto'], ['parcelas', 'Parcelamento'],
  ['preco_cupom', 'Preço com cupom'], ['cupom', 'Código do cupom'], ['rodape', 'Rodapé'],
];

export async function render(view) {
  const [t, msg] = await Promise.all([api('/api/template'), api('/api/settings/message')]);
  let store = t.stores[0];
  const drafts = { ...t.templates };

  const draw = () => {
    view.innerHTML = html`<div class="pg">
      <div class="topbar">
        <div><h1>Mensagens</h1><div class="sub">O modelo de cada loja. Cada grupo ainda pode ter cabeçalho, rodapé e modelo próprios em <a href="#/grupos">Grupos</a>.</div></div>
        <div class="actions"><button class="btn primary" id="save">${icon('check')} Salvar modelos</button></div>
      </div>
      <div class="grid g-main" style="align-items:start">
        <div class="stack" style="gap:16px">
          <div class="card">
            <div class="tabs-line" style="margin:-4px -4px 14px">${t.stores.map((s) => html`<button class="${s === store ? 'on' : ''}" data-s="${s}">${storeChip(s)}</button>`)}</div>
            <label class="f">Modelo de ${store}<textarea id="tpl" style="min-height:300px" placeholder="Escreva o modelo do post. Ex.: *{titulo}*&#10;Por: {preco_por}&#10;{link}">${drafts[store]}</textarea></label>
            <div class="row" style="margin-top:10px"><button class="btn sm ghost" id="reset">${icon('refresh')} Voltar ao padrão</button><span class="help">Precisa ter {link}. Mensagens copiadas com vários produtos saem como vieram.</span></div>
            <details style="margin-top:12px"><summary class="small muted" style="cursor:pointer">Variáveis disponíveis</summary><div class="kv" style="margin-top:8px">${VARS.map(([v, d]) => html`<dt class="mono">${v}</dt><dd style="font-family:var(--font)">${d}</dd>`)}</div></details>
          </div>
          <div class="card" id="blocks">
            <div class="card-h"><h3>Partes do post</h3><span class="hint">desligue o que não quer mostrar</span></div>
            <div class="grid g3">${BLOCKS.map(([k, l]) => html`<label class="switch"><input type="checkbox" name="${k}" ${t.blocks[k] ? 'checked' : ''}><span class="tr"></span>${l}</label>`)}</div>
          </div>
          <div class="card" id="msg">
            <div class="card-h"><h3>Imagem e rodapé</h3><button class="btn sm" id="save-msg">${icon('check')} Salvar</button></div>
            <div class="stack">
              <label class="switch"><input type="checkbox" name="card" ${msg.card ? 'checked' : ''}><span class="tr"></span>Gerar card com preço e marca (em vez da foto pura)</label>
              <label class="f">Como a imagem vai<select name="imageMode"><option value="preview" ${msg.imageMode === 'preview' ? 'selected' : ''}>Prévia do link (não enche a galeria de quem recebe)</option><option value="photo" ${msg.imageMode === 'photo' ? 'selected' : ''}>Foto com legenda</option></select></label>
              <div class="grid g2"><label class="f">Rodapé padrão {rodape}<input name="footer" value="${msg.footer}" placeholder="Ex.: Preço e estoque podem mudar a qualquer momento."></label><label class="f">Tamanho máximo do título<input name="titleMax" type="number" min="20" max="160" value="${msg.titleMax}" placeholder="Ex.: 60"></label></div>
            </div>
          </div>
        </div>
        <div class="stack" style="position:sticky;top:20px"><div class="eyebrow">Prévia</div><div id="ph"></div></div>
      </div></div>`;
    const pg = $('.pg', view);

    for (const b of $$('[data-s]', view)) b.onclick = () => {
      drafts[store] = $('#tpl', view).value;
      store = b.dataset.s;
      draw();
    };
    $('#reset', view).onclick = () => {
      $('#tpl', view).value = t.default;
      preview();
    };
    let tm = null;
    pg.addEventListener('input', () => {
      clearTimeout(tm);
      tm = setTimeout(preview, 250);
    });
    pg.addEventListener('change', preview);
    $('#save', view).onclick = (e) =>
      act(e.currentTarget, () => {
        drafts[store] = $('#tpl', view).value;
        return post('/api/template', { templates: drafts, blocks: formData($('#blocks', view)) });
      }, 'Modelos salvos');
    $('#save-msg', view).onclick = (e) => act(e.currentTarget, () => post('/api/settings/message', formData($('#msg', view))), 'Salvo');
    preview();
  };

  async function preview() {
    if (!$('#tpl', view)) return; // saiu da página
    const r = await post('/api/template/preview', { store, template: $('#tpl', view).value, blocks: formData($('#blocks', view)) }).catch((err) => ({ text: `⚠️ ${err.message}` }));
    const m = formData($('#msg', view));
    $('#ph', view).innerHTML = phone({ group: 'Gabanna Promos 🛍️', sub: 'prévia', text: r.text, image: '/logo.png', mode: m.imageMode, link: 'https://exemplo.com' });
  }
  draw();
}
