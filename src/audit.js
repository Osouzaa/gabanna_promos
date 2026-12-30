// Histórico de alterações: toda mudança feita pelo painel (ou pela API) vira um evento
// "audit.*" com um resumo legível, quem fez (IP) e os dados enviados, com segredos ocultos.
// Fica na Atividade (filtro "Alterações") e pode sair por webhook como qualquer evento.
import { emit } from './events.js';
import { getOffer } from './db.js';

const SECRET = /secret|password|senha|token|curl|cookie|imagedata|^current$|^next$|^again$|^backup$|webhookurl/i;
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// ações que já geram o próprio evento (aprovação, postagem, Instagram) ou não mudam nada
const SKIP = [
  /^\/api\/(simulate|link-info|ml-test|search-now)$/,
  /^\/api\/(template\/preview|preview\/template)$/,
  /^\/api\/connections\/magalu\/test$/,
  /^\/api\/webhooks\/outgoing\/[^/]+\/test$/,
  /^\/api\/approvals\//,
  /^\/api\/instagram\/publish\//,
  /^\/api\/radar\/run$/,
  /^\/api\/(queue\/[^/]+\/)?post-now$/,
];

const offerTitle = (id) => {
  const t = getOffer(id)?.title;
  return t ? `"${t.length > 50 ? `${t.slice(0, 49)}…` : t}"` : '';
};

/** [método, caminho, descrição] — a primeira que casar vale. */
const LABELS = [
  ['PATCH', /^\/api\/queue\/([^/]+)$/, (m) => `Editou a oferta ${offerTitle(m[1])}`],
  ['POST', /^\/api\/queue$/, (_m, b) => `Adicionou uma oferta${b?.link ? ` (${host(b.link)})` : ''}`],
  ['DELETE', /^\/api\/queue\/([^/]+)$/, () => 'Removeu uma oferta da fila'],
  ['POST', /^\/api\/queue\/([^/]+)\/pin$/, (m, b) => `${b?.pinned === false ? 'Desafixou' : 'Fixou no topo'} a oferta ${offerTitle(m[1])}`],
  ['POST', /^\/api\/queue\/([^/]+)\/schedule$/, (m) => `Agendou a oferta ${offerTitle(m[1])}`],
  ['POST', /^\/api\/blocked\/[^/]+\/release$/, () => 'Liberou uma oferta barrada para a fila'],
  ['DELETE', /^\/api\/blocked\//, () => 'Apagou uma oferta barrada'],
  ['POST', /^\/api\/posting\/paused$/, (_m, b) => (b?.paused ? 'Pausou a postagem automática' : 'Retomou a postagem automática')],
  ['POST', /^\/api\/posting$/, () => 'Alterou a postagem (intervalo, horário ou limite)'],
  ['POST', /^\/api\/settings\/approval$/, (_m, b) => `Mudou a aprovação para "${{ off: 'desligada', auto: 'só automáticas', all: 'todas' }[b?.mode] || b?.mode}"`],
  ['POST', /^\/api\/filters$/, () => 'Alterou os filtros das ofertas'],
  ['POST', /^\/api\/expiry$/, () => 'Alterou a validade das ofertas'],
  ['POST', /^\/api\/groups$/, () => 'Alterou os grupos de destino ou de origem'],
  ['POST', /^\/api\/group-settings\//, () => 'Personalizou a mensagem de um grupo'],
  ['POST', /^\/api\/group-role\//, () => 'Mudou o papel de um grupo'],
  ['POST', /^\/api\/template$/, (_m, b) => `Alterou o modelo da mensagem${b?.store ? ` (${b.store})` : ''}`],
  ['POST', /^\/api\/settings\/message$/, () => 'Alterou a mensagem (rodapé, imagem ou título)'],
  ['POST', /^\/api\/(coupon-rules|coupons)/, () => 'Alterou as regras de cupom'],
  ['DELETE', /^\/api\/coupons\//, () => 'Apagou um cupom encontrado'],
  ['POST', /^\/api\/senders$/, () => 'Alterou de quem copiar nos grupos'],
  ['POST', /^\/api\/stores\/(\w+)/, (m) => `Alterou a conexão com ${m[1] === 'shopee' ? 'a Shopee' : 'a Amazon'}`],
  ['POST', /^\/api\/(ml-link|ml-gerador)$/, () => 'Alterou a conexão com o Mercado Livre'],
  ['POST', /^\/api\/connections\/mercadolivre/, () => 'Alterou a conexão com o Mercado Livre'],
  ['POST', /^\/api\/connections\/magalu/, () => 'Alterou a conexão com o Magalu'],
  ['POST', /^\/api\/connections\/instagram\/settings$/, (_m, b) => `Alterou o Instagram (automático ${b?.auto ? 'ligado' : 'desligado'}, ${b?.mode === 'story' ? 'story' : 'feed'})`],
  ['POST', /^\/api\/connections\/instagram/, () => 'Alterou a conexão com o Instagram'],
  ['DELETE', /^\/api\/connections\/(\w+)/, (m) => `Desconectou ${m[1]}`],
  ['POST', /^\/api\/webhooks\/(incoming|outgoing)$/, (m, b) => `Criou um webhook de ${m[1] === 'incoming' ? 'entrada' : 'saída'}${b?.name ? ` "${b.name}"` : ''}`],
  ['PATCH', /^\/api\/webhooks\/(incoming|outgoing)\//, (m) => `Alterou um webhook de ${m[1] === 'incoming' ? 'entrada' : 'saída'}`],
  ['DELETE', /^\/api\/webhooks\/(incoming|outgoing)\//, (m) => `Apagou um webhook de ${m[1] === 'incoming' ? 'entrada' : 'saída'}`],
  ['POST', /^\/api\/radar\/settings$/, (_m, b) => `Alterou o radar de ofertas${b?.enabled !== undefined ? ` (${b.enabled ? 'ligado' : 'desligado'})` : ''}`],
  ['PUT', /^\/api\/config$/, () => 'Salvou a configuração completa (JSON)'],
  ['POST', /^\/api\/settings\/alerts$/, () => 'Alterou os avisos (WhatsApp e endereço de aviso)'],
  ['POST', /^\/api\/alerts\/test$/, () => 'Testou o endereço de aviso'],
  ['POST', /^\/api\/backup\/restore$/, (_m, b) => (b?.check ? 'Conferiu um arquivo de backup' : 'Restaurou um backup (configuração, ofertas e histórico)')],
  ['POST', /^\/api\/system\/restart$/, () => 'Reiniciou a plataforma'],
  ['POST', /^\/api\/account\/password$/, () => 'Trocou a senha do painel'],
  ['POST', /^\/api\/users$/, (_m, b) => `Adicionou ${b?.name ? `"${b.name}"` : 'uma pessoa'} à equipe (${b?.role || '—'})`],
  ['PATCH', /^\/api\/users\//, (_m, b) => `Alterou uma pessoa da equipe${b?.role ? ` (papel: ${b.role})` : ''}${b?.password ? ' e a senha dela' : ''}`],
  ['DELETE', /^\/api\/users\//, () => 'Removeu uma pessoa da equipe'],
  ['POST', /^\/api\/settings\/platform$/, () => 'Alterou nome ou endereço da plataforma'],
  ['POST', /^\/api\/whatsapp\/reconnect$/, () => 'Reconectou o WhatsApp'],
  ['POST', /^\/api\/whatsapp\/reset$/, () => 'Apagou a sessão do WhatsApp (novo QR)'],
  ['POST', /^\/api\/remote$/, () => 'Alterou o controle pelo WhatsApp'],
];

const host = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/** Cópia dos dados enviados sem segredos e sem conteúdo gigante (fotos em base64). */
export function redact(v, depth = 0) {
  if (depth > 4) return '…';
  if (Array.isArray(v)) return v.slice(0, 30).map((x) => redact(x, depth + 1));
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET.test(k) ? (x ? '••••' : x) : redact(x, depth + 1)]));
  }
  if (typeof v === 'string' && v.length > 300) return `${v.slice(0, 300)}… (+${v.length - 300})`;
  return v;
}

const clientIp = (req) => String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '');

export function audit(req, res, next) {
  if (!MUTATING.has(req.method) || !req.path.startsWith('/api/')) return next();
  // o título da oferta é lido antes da mudança (depois de removida ela some)
  const p = req.path;
  const label = () => {
    const b = req.body || {};
    for (const [method, re, fn] of LABELS) {
      if (method !== req.method) continue;
      const m = p.match(re);
      if (m) return fn(m, b);
    }
    return `${req.method} ${p}`;
  };
  const pre = /^\/api\/queue\/[^/]+/.test(p) ? label() : null;
  res.on('finish', () => {
    try {
      const ip = clientIp(req);
      if (p === '/api/login') {
        if (res.statusCode === 200) emit('audit.login', `${req.loginUser || '(sem nome)'} entrou no painel (${ip})`, { ip, user: req.loginUser, ua: String(req.headers['user-agent'] || '').slice(0, 120) });
        else if (res.statusCode === 401) emit('audit.login', `Senha errada ao entrar como ${req.loginUser || '(sem nome)'} (${ip})`, { ip, user: req.loginUser }, 'warn');
        return;
      }
      if (p === '/api/logout') return emit('audit.login', `${req.user?.name || '(sem nome)'} saiu do painel (${ip})`, { ip, user: req.user?.name });
      if (res.statusCode >= 400 || SKIP.some((re) => re.test(p))) return;
      emit('audit.change', pre || label(), { method: req.method, path: p, ip, user: req.user?.name || '(sem nome)', body: redact(req.body || {}) });
    } catch (err) {
      console.error('[auditoria]', err.message);
    }
  });
  next();
}
