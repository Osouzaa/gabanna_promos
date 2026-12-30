import { api, html, $, $$, emptyState } from '../core.js';
import { onActivity } from '../app.js';
import { eventRow } from './dashboard.js';

const FILTERS = [['', 'Tudo'], ['offer.', 'Ofertas'], ['offer.posted', 'Postadas'], ['instagram.', 'Instagram'], ['whatsapp.', 'WhatsApp'], ['connection.', 'Conexões'], ['radar.', 'Radar'], ['audit.', 'Alterações']];

export async function render(view) {
  let type = '';
  let events = [];
  const draw = () => {
    view.innerHTML = html`
      <div class="topbar"><div><h1>Atividade</h1><div class="sub">Tudo o que a plataforma fez, ao vivo e guardado por 30 dias.</div></div></div>
      <div class="chips" style="margin-bottom:14px">${FILTERS.map(([id, l]) => html`<button class="chip ${type === id ? 'on' : ''}" data-t="${id}">${l}</button>`)}</div>
      <div class="card">${events.length ? html`<div class="feed" id="feed" style="max-height:none">${events.map((e) => html`<div>${eventRow(e)}<div class="faint small" style="margin:-6px 0 4px 44px">${new Date(e.at).toLocaleString('pt-BR')}</div></div>`)}</div>` : emptyState('pulse', 'Sem eventos', 'Nada aconteceu ainda com esse filtro.')}</div>`;
    for (const b of $$('[data-t]', view)) b.onclick = () => ((type = b.dataset.t), load());
  };
  async function load() {
    events = await api(`/api/events?limit=300&type=${encodeURIComponent(type)}`);
    draw();
  }
  await load();
  return onActivity((e) => {
    if (type && !e.type.startsWith(type)) return;
    $('#feed', view)?.insertAdjacentHTML('afterbegin', String(eventRow(e, true)));
  });
}
