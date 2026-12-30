// Casca da plataforma: menu, rotas (#/pagina), eventos ao vivo e contadores.
import { api, post, prefetch, lastWrite, html, icon, $, toast, THEMES, getTheme, applyTheme } from './core.js';

const PAGES = [
  { sep: 'Operação' },
  { id: '', label: 'Dashboard', icon: 'home', load: () => import('./pages/dashboard.js') },
  { id: 'aprovacao', label: 'Aprovação', icon: 'checks', count: 'pending', load: () => import('./pages/approvals.js') },
  { id: 'fila', label: 'Fila de envio', icon: 'queue', count: 'ready', load: () => import('./pages/queue.js') },
  { id: 'sequencia', label: 'Sequência de lojas', icon: 'refresh', load: () => import('./pages/sequence.js') },
  { id: 'cupons', label: 'Cupons', icon: 'ticket', load: () => import('./pages/coupons.js') },
  { id: 'radar', label: 'Radar de ofertas', icon: 'radar', load: () => import('./pages/radar.js') },
  { id: 'produtos', label: 'Produtos', icon: 'box', load: () => import('./pages/products.js') },
  { id: 'atividade', label: 'Atividade', icon: 'pulse', load: () => import('./pages/activity.js') },
  { sep: 'Distribuição' },
  { id: 'grupos', label: 'Grupos', icon: 'users', load: () => import('./pages/groups.js') },
  { id: 'mensagens', label: 'Mensagens', icon: 'msg', load: () => import('./pages/messages.js') },
  { id: 'cliques', label: 'Cliques', icon: 'link', load: () => import('./pages/clicks.js') },
  { id: 'instagram', label: 'Instagram', icon: 'ig', load: () => import('./pages/instagram.js') },
  { sep: 'Integrações' },
  { id: 'conexoes', label: 'Conexões', icon: 'plug', health: true, load: () => import('./pages/connections.js') },
  { id: 'webhooks', label: 'Webhooks', icon: 'hook', load: () => import('./pages/webhooks.js') },
  { sep: 'Sistema' },
  { id: 'configuracoes', label: 'Configurações', icon: 'gear', load: () => import('./pages/settings.js') },
];

export const state = { overview: null, listeners: new Set() };
/** Páginas assinam os eventos ao vivo; o retorno cancela a assinatura. */
export const onActivity = (fn) => {
  state.listeners.add(fn);
  return () => state.listeners.delete(fn);
};

function renderNav() {
  const cur = route().page;
  $('#nav').innerHTML = PAGES.map((p) =>
    p.sep
      ? html`<div class="sep">${p.sep}</div>`
      : html`<a href="#/${p.id}" class="${cur === p.id ? 'on' : ''}" ${cur === p.id ? 'aria-current="page"' : ''}>${icon(p.icon)}<span>${p.label}</span>${p.count ? html`<span class="badge ${p.count === 'pending' ? 'accent' : ''}" data-count="${p.count}" hidden></span>` : ''}${p.health ? html`<span class="badge" data-health hidden></span>` : ''}</a>`,
  ).join('');
  paintCounts();
}

function paintCounts() {
  const o = state.overview;
  if (!o) return;
  for (const el of document.querySelectorAll('[data-count]')) {
    const n = o.kpis[el.dataset.count];
    el.textContent = n;
    el.hidden = !n;
  }
  const bad = Object.values(o.connections).filter((h) => h !== 'ok').length;
  const hb = document.querySelector('[data-health]');
  if (hb) {
    hb.hidden = !o.connections || o.connections.whatsapp === 'ok';
    hb.className = 'badge bad';
    hb.textContent = '!';
    hb.title = `${bad} conexão(ões) pedindo atenção`;
  }
  const wa = o.whatsapp.status;
  const waText = `${wa.charAt(0).toUpperCase()}${wa.slice(1)}${o.whatsapp.me ? ` · ${o.whatsapp.me}` : ''}`;
  $('#wa-mini').innerHTML = html`<i class="dot ${wa === 'conectado' ? 'ok' : wa === 'desconectado' ? 'bad' : 'warn'}"></i><span><b>WhatsApp</b><small>${waText}</small></span>`;
  $('#wa-mini').title = `WhatsApp: ${waText}`;
  $('#ver').textContent = `v${o.platform.version} · ${o.platform.db === 'postgres' ? 'Postgres' : 'SQLite'}`;
  $('#brand-name').textContent = o.platform.name;
  document.title = `${o.kpis.pending ? `(${o.kpis.pending}) ` : ''}${o.platform.name} · Plataforma`;
}

// várias partes da tela pedem o resumo ao mesmo tempo: a mesma resposta serve a todas, desde que
// tenha sido pedida há pouco e depois da última alteração
let overview = { at: 0, promise: null };
export function refreshOverview({ force = false } = {}) {
  if (!force && overview.promise && Date.now() - overview.at < 1500 && overview.at > lastWrite) return overview.promise;
  const mine = { at: Date.now() };
  mine.promise = api('/api/overview').then(
    (o) => {
      if (overview === mine) {
        state.overview = o;
        paintCounts();
      }
      return state.overview || o;
    },
    () => state.overview,
  );
  overview = mine;
  return mine.promise;
}

function route() {
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  return { page: path.split('/')[0], query: new URLSearchParams(query) };
}

let cleanup = null;
async function navigate() {
  const r = route();
  const page = PAGES.find((p) => p.id === r.page) || PAGES[1];
  renderNav();
  $('#side').classList.remove('open');
  for (const o of document.querySelectorAll('.overlay')) o.remove(); // modal aberto não atravessa páginas
  cleanup?.();
  cleanup = null;
  const view = $('#view');
  view.innerHTML = '<div class="skeleton" style="height:40px;width:280px;margin-bottom:24px"></div><div class="grid g4">' + '<div class="skeleton" style="height:130px"></div>'.repeat(4) + '</div>';
  try {
    const mod = await page.load();
    if (route().page !== r.page) return; // trocou de página enquanto carregava
    cleanup = (await mod.render(view, r.query)) || null;
    view.focus({ preventScroll: true });
  } catch (err) {
    view.innerHTML = html`<div class="alert bad">${icon('alert')}<div><b>Não consegui abrir esta página.</b><br>${err.message}</div></div>`;
    console.error(err);
  }
}

// ---- Ao vivo (Server-Sent Events) -----------------------------------------------------------
function connectStream() {
  const es = new EventSource('/api/stream');
  const live = (on) => {
    for (const el of [$('#live'), $('#m-live')]) el.innerHTML = html`<i class="dot ${on ? 'ok' : 'warn'}"></i> ${el.id === 'live' ? (on ? 'AO VIVO' : 'RECONECTANDO') : ''}`;
  };
  es.onopen = () => live(true);
  es.onerror = () => live(false);
  let t = null;
  es.addEventListener('activity', (msg) => {
    const e = JSON.parse(msg.data);
    for (const fn of state.listeners) fn(e);
    clearTimeout(t);
    t = setTimeout(() => refreshOverview({ force: true }), 400);
  });
}

addEventListener('hashchange', navigate);

// tema: escuro → claro → automático
const ORDER = ['dark', 'light', 'auto'];
const paintTheme = () => {
  const t = getTheme();
  $('#theme').innerHTML = html`${icon(THEMES[t][1])}<span>${THEMES[t][0] === 'Automático' ? 'Auto' : THEMES[t][0]}</span>`;
  $('#theme').title = `Tema: ${THEMES[t][0]} (clique para trocar)`;
};
$('#theme').onclick = () => applyTheme(ORDER[(ORDER.indexOf(getTheme()) + 1) % 3]);
addEventListener('themechange', paintTheme);
paintTheme();
$('#menu-btn').onclick = () => $('#side').classList.toggle('open');
// quem está logado (só aparece quando a plataforma tem equipe)
fetch('/api/session').then((r) => r.json()).then((s) => {
  if (!s.team || !s.user) return;
  $('#who').hidden = false;
  $('#who-name').textContent = s.user.name;
  $('#who-role').textContent = { admin: 'ADMIN', operador: 'OPERADOR', leitor: 'LEITOR' }[s.user.role] || '';
}).catch(() => {});
$('#logout').onclick = async () => {
  await post('/api/logout').catch(() => {});
  location.href = '/login';
};

refreshOverview();
navigate();
connectStream();
setInterval(() => document.hidden || refreshOverview(), 30e3);
addEventListener('visibilitychange', () => document.hidden || refreshOverview());

// adianta a próxima página: dados ao passar o mouse (ou tocar) no menu e código quando sobrar tempo
for (const ev of ['pointerover', 'touchstart', 'focusin'])
  $('#nav').addEventListener(ev, (e) => {
    const id = e.target.closest('a')?.getAttribute('href').slice(2);
    if (id === undefined || id === route().page) return;
    PAGES.find((p) => p.id === id)?.load().catch(() => {});
    for (const u of window.GP_DATA?.[id] || []) prefetch(u);
  }, { passive: true });
(window.requestIdleCallback || ((fn) => setTimeout(fn, 1500)))(() => PAGES.forEach((p) => p.load?.().catch(() => {})));

// volta do OAuth (#/conexoes?ok=instagram)
const q = route().query;
if (q.get('ok')) toast(`Conta conectada: ${q.get('ok')}`);
if (q.get('erro')) toast(q.get('erro'), 'err');
