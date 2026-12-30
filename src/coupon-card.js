// Desenho do post de cupom: um tíquete na cor da loja, com o desconto em destaque e o código.
// Só monta o SVG; quem gera o arquivo é o card.js.
const FONT = "Inter, 'Segoe UI', 'DejaVu Sans', Arial, sans-serif";
const MONO = "'DejaVu Sans Mono', Consolas, monospace";
const SIZE = 1080;

const xml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const plain = (s) => String(s ?? '').replace(/[\p{Extended_Pictographic}️‍*_~`]/gu, '').replace(/\s+/g, ' ').trim();

const PERCENT = /(?:até\s+)?\b\d{1,3}(?:,\d)?\s*%(?:\s*(?:off\b|de\s+desconto|de\s+cashback|cashback))?/i;
const MONEY_OFF = /(?:até\s+)?R\$\s*\d[\d.]*(?:,\d{1,2})?\s*(?:off\b|de\s+desconto|de\s+cashback|cashback)/i;
const MONEY_FIRST = /^R\$\s*\d[\d.]*(?:,\d{1,2})?(?=\s*(?:$|em\b|acima\b|nas?\b|para\b))/i;
const FREE = /frete\s+gr[áa]tis/i;

/**
 * Separa o destaque do resto: "30% OFF limitado a R$ 60" → { big: '30% OFF', rest: 'limitado a R$ 60' }.
 * Sem desconto claro no texto, `big` é null: a imagem nunca inventa um valor.
 */
export function couponHeadline(benefit) {
  // "Cupom Magalu R$ 200 OFF em R$ 2.000": a loja já está escrita no tíquete
  const text = plain(benefit).replace(/^cupom\s+(?:mercado\s+livre|shopee|amazon|magalu)(?:\s+oferece)?\s*:?\s*(?=\S)/i, '');
  const m = [MONEY_FIRST, MONEY_OFF, PERCENT].map((re) => text.match(re)).filter(Boolean).sort((a, b) => a.index - b.index)[0] || text.match(FREE);
  if (!m) return { big: null, rest: text };
  let big = m[0].replace(/\s*%/, '%').replace(/R\$\s*/i, 'R$ ').replace(/de\s+desconto/i, 'OFF').replace(/de\s+cashback/i, 'cashback').toUpperCase();
  if (!/OFF|CASHBACK|FRETE/.test(big)) big += ' OFF';
  // destaque no meio da frase: a frase inteira explica melhor do que o pedaço que sobra
  const rest = m.index === 0 ? text.slice(m[0].length).replace(/^[\s,.:;–—-]+/, '') : text;
  return { big, rest };
}

/** Quebra em até `max` linhas (estimativa por caractere). */
function wrap(text, fontSize, width, max) {
  const perLine = Math.floor(width / (fontSize * 0.55));
  const lines = [''];
  for (const w of text.replace(/R\$ (?=\d)/g, 'R$\u00a0').split(' ')) {
    const cur = lines.at(-1);
    if (!cur || `${cur} ${w}`.length <= perLine) lines[lines.length - 1] = `${cur} ${w}`.trim();
    else lines.push(w);
  }
  if (lines.length > max) {
    lines.length = max;
    lines[max - 1] = `${lines[max - 1].slice(0, perLine - 1).trimEnd()}…`;
  }
  return lines;
}
const fit = (text, width, max, em) => Math.min(max, Math.floor(width / (Math.max(1, text.length) * em)));

/** o = { store, coupons: [{ code, benefit }], title }, color e ink são as cores da loja. */
export function couponSvg({ store, coupons = [], title = '' }, color, ink) {
  const T = { x: 70, y: 180, w: SIZE - 140, h: 660, cut: 440 }; // tíquete e a altura do picote
  const inner = T.w - 130;
  const cx = SIZE / 2;
  const text = (y, size, weight, s, extra = '') => `<text x="${cx}" y="${y}" text-anchor="middle" font-family="${FONT}" font-size="${size}" font-weight="${weight}" ${extra}>${xml(s)}</text>`;
  const several = coupons.length > 1;
  const parts = [];

  // parte de cima, na cor da loja
  const head = several ? { big: `${coupons.length} CUPONS`, rest: 'Escolha o seu e aproveite' } : couponHeadline(coupons[0]?.benefit || (coupons.length && title.startsWith(`Cupom ${store}:`) ? '' : title));
  const big = head.big || 'CUPOM NOVO';
  const lines = head.rest ? wrap(head.rest, 40, inner, 2) : [];
  const size = fit(big, inner, 170, 0.66);
  const mid = T.y + 250 - (lines.length ? lines.length * 24 : 0);
  parts.push(text(T.y + 78, 34, 700, `CUPOM ${store.toUpperCase()}`, `fill="${ink}" letter-spacing="3"`));
  parts.push(text(mid + size * 0.36 + 10, size, 800, big, `fill="${ink}" letter-spacing="-2"`));
  lines.forEach((l, i) => parts.push(text(mid + size * 0.36 + 82 + i * 50, 40, 600, l, `fill="${ink}"`)));

  // parte de baixo, branca: o(s) código(s)
  const low = T.y + T.cut;
  const lowH = T.h - T.cut;
  if (several) {
    const shown = coupons.slice(0, 4);
    const two = shown.length > 2;
    const w = (inner - 20) / 2;
    const h = two ? 78 : 116;
    shown.forEach((c, i) => {
      const alone = two && shown.length === 3 && i === 2;
      const x = alone ? cx - w / 2 : cx - w - 10 + (i % 2) * (w + 20);
      const y = low + (two ? 22 + Math.floor(i / 2) * 96 : (lowH - h) / 2);
      const s = fit(c.code, w - 40, 44, 0.64);
      parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="18" fill="#fbf4ec" stroke="#8a5a34" stroke-width="3" stroke-dasharray="12 8"/>
        <text x="${x + w / 2}" y="${y + h / 2 + s * 0.35}" text-anchor="middle" font-family="${MONO}" font-size="${s}" font-weight="700" fill="#2a150d">${xml(c.code)}</text>`);
    });
  } else if (coupons.length) {
    const { code } = coupons[0];
    const s = fit(code, inner - 60, 84, 0.64);
    parts.push(text(low + 56, 28, 600, 'Use o código', 'fill="#7a5a45"'));
    parts.push(`<rect x="${cx - inner / 2}" y="${low + 78}" width="${inner}" height="112" rx="22" fill="#fbf4ec" stroke="#8a5a34" stroke-width="4" stroke-dasharray="16 10"/>
      <text x="${cx}" y="${low + 134 + s * 0.35}" text-anchor="middle" font-family="${MONO}" font-size="${s}" font-weight="700" fill="#2a150d">${xml(code)}</text>`);
  } else {
    parts.push(text(low + lowH / 2 + 18, 50, 800, 'Resgate pelo link', 'fill="#2a150d"'));
  }

  const r = 34; // raio do recorte lateral
  const outline = `M${T.x + 36} ${T.y}H${T.x + T.w - 36}a36 36 0 0 1 36 36V${low - r}a${r} ${r} 0 0 0 0 ${2 * r}V${T.y + T.h - 36}a36 36 0 0 1-36 36H${T.x + 36}a36 36 0 0 1-36-36V${low + r}a${r} ${r} 0 0 0 0-${2 * r}V${T.y + 36}a36 36 0 0 1 36-36Z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4a2719"/><stop offset="1" stop-color="#2a150d"/></linearGradient>
      <radialGradient id="glow" cx=".5" cy=".1" r=".8"><stop offset="0" stop-color="#d6a66b" stop-opacity=".34"/><stop offset="1" stop-color="#d6a66b" stop-opacity="0"/></radialGradient>
      <clipPath id="ticket"><path d="${outline}"/></clipPath>
      <filter id="shadow" x="-10%" y="-10%" width="120%" height="130%"><feGaussianBlur stdDeviation="16"/></filter>
    </defs>
    <rect width="${SIZE}" height="${SIZE}" fill="url(#bg)"/><rect width="${SIZE}" height="${SIZE}" fill="url(#glow)"/>
    ${text(112, 50, 800, 'Chegou cupom!', 'fill="#f2e4d4"')}
    <path d="${outline}" transform="translate(0 14)" fill="#000" opacity=".45" filter="url(#shadow)"/>
    <g clip-path="url(#ticket)"><rect x="${T.x}" y="${T.y}" width="${T.w}" height="${T.h}" fill="#ffffff"/><rect x="${T.x}" y="${T.y}" width="${T.w}" height="${T.cut}" fill="${color}"/></g>
    <line x1="${T.x + r + 16}" y1="${low}" x2="${T.x + T.w - r - 16}" y2="${low}" stroke="#2a150d" stroke-opacity=".45" stroke-width="4" stroke-dasharray="4 14" stroke-linecap="round"/>
    ${parts.join('\n')}
    <text x="70" y="944" font-family="${FONT}" font-size="38" font-weight="700" fill="#f2e4d4">Corre, pode acabar</text>
    <text x="70" y="992" font-family="${FONT}" font-size="28" font-weight="500" fill="#c9a98a">${coupons.length ? 'Copie o código na mensagem' : 'O link está na mensagem'}</text>
  </svg>`;
}
