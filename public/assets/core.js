// Base do painel: API, ícones, formatação, modal, toast e a prévia do WhatsApp.

// Respostas pedidas com antecedência (ao abrir o painel ou passar o mouse no menu). Cada uma serve
// uma vez, por poucos segundos, e nenhuma vale depois de uma alteração.
const WARM_MS = 5000;
const warm = window.GP_WARM || {};
export let lastWrite = 0;
/** Algo mudou no robô: o que foi pedido antes disso não vale mais. */
export const markStale = () => (lastWrite = Date.now());
export function prefetch(url) {
  if (warm[url] && Date.now() - warm[url].at < WARM_MS) return;
  const res = fetch(url);
  res.catch(() => {});
  warm[url] = { at: Date.now(), res };
}
function takeWarm(url) {
  const w = warm[url];
  delete warm[url];
  return w && Date.now() - w.at < WARM_MS && w.at > lastWrite ? w.res : null;
}

export async function api(url, opts = {}) {
  const init = { ...opts, headers: { ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(opts.headers || {}) } };
  if (init.body !== undefined && typeof init.body !== 'string') init.body = JSON.stringify(init.body);
  const write = init.method && init.method !== 'GET';
  if (write) lastWrite = Date.now();
  const early = write ? null : takeWarm(url);
  const res = (early && (await early.catch(() => null))) || (await fetch(url, init));
  if (write) lastWrite = Date.now();
  if (res.status === 401) {
    location.href = `/login?next=${encodeURIComponent(location.pathname + location.hash)}`;
    throw new Error('Faça login de novo');
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(json.error || `Erro ${res.status}`);
  return json;
}
export const post = (url, body = {}) => api(url, { method: 'POST', body });
export const del = (url) => api(url, { method: 'DELETE' });

// ---- HTML seguro --------------------------------------------------------------------------
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
/** Template HTML: valores são escapados, exceto os marcados com raw(). */
// HTML já seguro: pode ser colocado dentro de outro html`` sem escapar de novo.
class Safe extends String {}
export function html(strings, ...vals) {
  return new Safe(strings.reduce((out, s, i) => out + s + (i < vals.length ? val(vals[i]) : ''), ''));
}
export const raw = (s) => new Safe(s ?? '');
function val(v) {
  if (v == null || v === false) return '';
  if (Array.isArray(v)) return v.map(val).join('');
  if (v instanceof Safe) return String(v);
  return esc(v);
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---- Formatação ---------------------------------------------------------------------------
export const brl = (n) => (n == null || n === '' ? '' : Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
export const num = (n) => Number(n || 0).toLocaleString('pt-BR');
export function ago(t) {
  if (!t) return '—';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 0) return inT(t);
  if (s < 45) return 'agora';
  if (s < 3600) return `há ${Math.round(s / 60)} min`;
  if (s < 86400) return `há ${Math.round(s / 3600)} h`;
  return `há ${Math.round(s / 86400)} d`;
}
export function inT(t) {
  const s = Math.round((t - Date.now()) / 1000);
  if (s <= 0) return 'agora';
  if (s < 60) return `em ${s} s`;
  if (s < 3600) return `em ${Math.round(s / 60)} min`;
  return `em ${Math.round(s / 3600)} h`;
}
export const clock = (t) => (t ? new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '');
export const dateTime = (t) => (t ? new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
export function countdown(t) {
  const s = Math.max(0, Math.round((t - Date.now()) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}h${String(m).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${ss}`;
}

export const STORE_COLORS = { 'Mercado Livre': '#ffe600', Shopee: '#ee4d2d', Amazon: '#ff9900', Magalu: '#0086ff', Shein: '#ffffff' };
export const storeChip = (s) => html`<span class="store"><i style="background:${STORE_COLORS[s] || '#7a6656'}"></i>${s || 'Loja'}</span>`;
export const ORIGIN = { grupo: 'Grupo copiado', painel: 'Painel', busca: 'Busca Shopee', webhook: 'Webhook', radar: 'Radar' };
export const STATUS = {
  pending: ['Aguardando', 'warn'], queued: ['Na fila', 'info'], blocked: ['Barrada', 'bad'], posted: ['Postada', 'ok'],
  failed: ['Falhou', 'bad'], rejected: ['Reprovada', ''], expired: ['Venceu', ''], removed: ['Removida', ''],
};
export const statusBadge = (s) => html`<span class="badge ${(STATUS[s] || [])[1] || ''}">${(STATUS[s] || [s])[0]}</span>`;
export function priceBlock(o) {
  const off = o.price && o.oldPrice > o.price ? Math.round((1 - o.price / o.oldPrice) * 100) : o.discount || o.discountPct;
  if (!o.price) return html`<span class="muted small">sem preço</span>`;
  return html`<span class="price">${brl(o.price)}${o.oldPrice > o.price ? raw(`<s>${esc(brl(o.oldPrice))}</s>`) : ''}</span>${off ? raw(` <span class="off">−${off}%</span>`) : ''}`;
}

// ---- Ícones (traço 1.8, 24px) ----------------------------------------------------------------
const P = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
  ticket: '<path d="M3 7a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v3a2 2 0 0 0 0 4v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-3a2 2 0 0 0 0-4zM15 6v2M15 11v2M15 16v2"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  checks: '<path d="m2 12.5 4.5 4.5L16 7.5M10 17l1 1 10-10.5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  queue: '<path d="M4 6h16M4 12h16M4 18h10"/>',
  box: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M21.5 20a6.5 6.5 0 0 0-4-6"/>',
  msg: '<path d="M4 5h16v11H9l-5 4z"/>',
  plug: '<path d="M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5"/>',
  hook: '<circle cx="6" cy="18" r="3"/><circle cx="18" cy="18" r="3"/><circle cx="12" cy="6" r="3"/><path d="m10.5 8.6-3 6.8M13.5 8.6l3 6.8M9 18h6"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  pulse: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  send: '<path d="M21 3 10 14M21 3l-7 18-4-7-7-4z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  pin: '<path d="M12 17v5M8 3h8l-1 6 3 3v2H6v-2l3-3z"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  play: '<path d="M7 4v16l13-8z"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  alert: '<path d="M12 3 2 20h20zM12 10v4M12 17v.5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.5-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.5 4.5L20 16M20 20v-4h-4"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 17-5-5-9 8"/>',
  ig: '<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r=".8" fill="currentColor"/>',
  wa: '<path d="M4 20l1.3-4A8 8 0 1 1 8 18.7z"/><path d="M9 9.5c0 3 2.5 5.5 5.5 5.5l1-1.5-2-1-1 .8A4 4 0 0 1 10.7 11l.8-1-1-2z"/>',
  db: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  logout: '<path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 16l-4-4 4-4M6 12h10"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3"/>',
  ext: '<path d="M14 4h6v6M20 4 10 14M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  auto: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18a9 9 0 0 0 0-18z" fill="currentColor"/>',
  radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12 19 5"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2"/>',
  down: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  up: '<path d="M12 16V5M7 9l5-5 5 5M5 20h14"/>',
  heart: '<path d="M12 20s-7-4.5-9-9a5 5 0 0 1 9-3 5 5 0 0 1 9 3c-2 4.5-9 9-9 9z"/>',
  chat: '<path d="M21 12a8 8 0 0 1-11.5 7.2L4 20l1-4.5A8 8 0 1 1 21 12z"/>',
};
export const icon = (name, cls = '') => raw(`<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`);

// ---- Toast, modal, confirmação ----------------------------------------------------------------
export function toast(msg, type = 'ok') {
  let box = $('.toasts');
  if (!box) {
    box = document.createElement('div');
    box.className = 'toasts';
    box.setAttribute('role', 'status');
    document.body.append(box);
  }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = html`${icon(type === 'err' ? 'alert' : 'check')}<div>${msg}</div>`;
  box.append(el);
  setTimeout(() => el.remove(), type === 'err' ? 7000 : 3800);
}

/** Abre um modal. body = HTML; retorna { el, close }. */
export function modal({ title, body, foot = '', wide = false, onClose }) {
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = html`<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${title}">
    <div class="modal-h"><h3>${title}</h3><button class="btn ghost icon" data-x aria-label="Fechar">${icon('x')}</button></div>
    <div class="modal-b">${raw(body)}</div>${foot ? raw(`<div class="modal-f">${foot}</div>`) : ''}</div>`;
  const close = () => {
    ov.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.();
  };
  const onKey = (e) => e.key === 'Escape' && close();
  ov.addEventListener('mousedown', (e) => e.target === ov && close());
  ov.querySelector('[data-x]').onclick = close;
  document.addEventListener('keydown', onKey);
  document.body.append(ov);
  setTimeout(() => ov.querySelector('input,textarea,select,button.primary')?.focus(), 30);
  return { el: ov, close };
}

export function confirmBox(text, { ok = 'Confirmar', danger = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const m = modal({
      title: 'Confirmar',
      body: html`<p style="margin:0">${text}</p>`,
      foot: html`<button class="btn ghost" data-no>Cancelar</button><button class="btn ${danger ? 'bad' : 'primary'}" data-yes>${ok}</button>`,
      onClose: () => !done && resolve(false),
    });
    m.el.querySelector('[data-no]').onclick = () => m.close();
    m.el.querySelector('[data-yes]').onclick = () => {
      done = true;
      m.close();
      resolve(true);
    };
  });
}

/** Roda uma ação mostrando "carregando" no botão e o erro num toast. */
export async function act(btn, fn, okMsg) {
  btn?.classList.add('busy');
  try {
    const r = await fn();
    if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg);
    return r;
  } catch (err) {
    toast(err.message, 'err');
    return undefined;
  } finally {
    btn?.classList.remove('busy');
  }
}

export async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copiado');
  } catch {
    toast('Não consegui copiar: selecione e copie à mão', 'err');
  }
}

/** Valores de um formulário: name → valor (checkbox vira true/false). */
export function formData(root) {
  const out = {};
  for (const el of $$('[name]', root)) {
    if (el.type === 'checkbox') {
      if (el.dataset.multi) (out[el.name] ||= []).push(...(el.checked ? [el.value] : []));
      else out[el.name] = el.checked;
    } else if (el.type === 'radio') {
      if (el.checked) out[el.name] = el.value;
    } else out[el.name] = el.value;
  }
  return out;
}

// ---- WhatsApp -----------------------------------------------------------------------------------
/** Texto com a formatação do WhatsApp: *negrito*, _itálico_, ~riscado~, links. */
export function waFormat(text) {
  return esc(text)
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<b>$2</b>')
    .replace(/(^|[\s(])_([^_\n]+)_/g, '$1<i>$2</i>')
    .replace(/(^|[\s(])~([^~\n]+)~/g, '$1<s>$2</s>');
}

const ticks = '<svg viewBox="0 0 16 11" fill="none" stroke="currentColor" stroke-width="1.5"><path d="m1 6 3 3 6-7M6 9l1 1 6-8"/></svg>';

/** Celular com a conversa do grupo mostrando o post exatamente como sai. */
export function phone({ group = 'Grupo de ofertas', sub = 'você', text = '', image = null, mode = 'preview', link = '' }) {
  const host = (() => {
    try {
      return new URL(link).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  })();
  const img = image
    ? mode === 'photo'
      ? html`<div class="pv"><img src="${image}" alt="" loading="lazy" onerror="this.parentNode.remove()"></div>`
      : html`<div class="pv"><img src="${image}" alt="" loading="lazy" onerror="this.parentNode.remove()"><div class="meta"><b>Gabanna Promos</b><span>${host}</span></div></div>`
    : '';
  return html`<div class="phone"><div class="scr">
    <div class="wa-top"><div class="av" style="background-image:url(/assets/logo-112.webp)"></div><div class="ellipsis"><b class="ellipsis">${group}</b><span>${sub}</span></div></div>
    <div class="wa-body"><div class="bubble">${img}<div class="tx">${raw(waFormat(text))}</div><div class="tm">${clock(Date.now())} ${raw(ticks)}</div></div></div>
  </div></div>`;
}

/** Modal com a prévia: um celular por grupo de destino + legenda do Instagram. */
export async function openPreview(id) {
  const m = modal({ title: 'Como vai sair no WhatsApp', wide: true, body: '<div class="skeleton" style="height:420px"></div>' });
  try {
    const p = await api(`/api/preview/${id}`);
    const groups = p.groups.length ? p.groups : [{ jid: '', name: 'Seu grupo', accepts: true, text: p.text }];
    let cur = 0;
    const draw = () => {
      const g = groups[cur];
      m.el.querySelector('.modal-b').innerHTML = html`
        <div class="row spread"><div>${storeChip(p.store)} <span class="muted small">· ${p.card ? 'card com preço' : 'foto do produto'} · ${p.imageMode === 'photo' ? 'enviada como foto' : 'imagem como prévia do link'}</span></div>
          ${groups.length > 1 ? raw(html`<div class="seg">${groups.map((x, i) => raw(html`<button class="${i === cur ? 'on' : ''}" data-g="${i}">${x.name}${x.accepts ? '' : ' (não recebe)'}</button>`))}</div>`) : ''}</div>
        <div class="grid g2" style="align-items:start">
          ${phone({ group: g.name, sub: g.accepts ? 'receberá este post' : 'este grupo não recebe essa loja', text: g.text, image: p.image, mode: p.imageMode, link: p.link })}
          <div class="stack">
            <div class="eyebrow">Texto do post</div>
            <pre class="code" style="white-space:pre-wrap">${g.text}</pre>
            <div class="eyebrow" style="margin-top:8px">Legenda no Instagram</div>
            <pre class="code" style="white-space:pre-wrap">${p.instagramCaption}</pre>
          </div>
        </div>`;
      for (const b of $$('[data-g]', m.el)) b.onclick = () => {
        cur = Number(b.dataset.g);
        draw();
      };
    };
    draw();
  } catch (err) {
    m.el.querySelector('.modal-b').innerHTML = html`<div class="alert bad">${icon('alert')}<div>${err.message}</div></div>`;
  }
}

export const thumbStyle = (t) => (t ? `background-image:url('${String(t).replace(/'/g, '%27')}')` : '');
export const emptyState = (ic, title, text, extra = '') => html`<div class="empty">${icon(ic)}<h3>${title}</h3><div>${text}</div>${raw(extra)}</div>`;

// ---- Tema claro / escuro ----------------------------------------------------------------------
// 'auto' segue o sistema (celular no modo claro → painel claro). Fica salvo neste aparelho.
export const THEMES = { dark: ['Escuro', 'moon'], light: ['Claro', 'sun'], auto: ['Automático', 'auto'] };
export const getTheme = () => localStorage.getItem('gp-theme') || 'auto';
const sysLight = matchMedia('(prefers-color-scheme: light)');
export function applyTheme(t = getTheme()) {
  localStorage.setItem('gp-theme', t);
  const real = t === 'auto' ? (sysLight.matches ? 'light' : 'dark') : t;
  document.documentElement.dataset.theme = real;
  document.getElementById('tc')?.setAttribute('content', real === 'light' ? '#f6efe7' : '#0b0806');
  dispatchEvent(new CustomEvent('themechange', { detail: { theme: t, real } }));
}
sysLight.addEventListener('change', () => getTheme() === 'auto' && applyTheme('auto'));
