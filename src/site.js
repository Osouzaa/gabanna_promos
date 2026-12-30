// Página pública de apresentação (endereço "/"). O HTML fica em public/site.html e os links do
// grupo e do Instagram vêm de Configurações → Plataforma e conta.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './paths.js';
import { config } from './config.js';

const FILE = path.join(ROOT, 'public', 'site.html');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const RULES = {
  groupUrl: { ok: /^https:\/\/(chat\.whatsapp\.com|(www\.)?whatsapp\.com\/channel|wa\.me)\/[\w\-/?=&%.]+$/, error: 'Link do grupo inválido: cole o convite do WhatsApp (https://chat.whatsapp.com/...)' },
  instagramUrl: { ok: /^https:\/\/(www\.)?instagram\.com\/[\w.]+\/?(\?[\w\-=&%.]*)?$/, error: 'Instagram inválido: cole o endereço do perfil (https://www.instagram.com/seuperfil)' },
};

/** Confere um link da página pública. Vazio vale: o botão dele some da página. */
export function siteLink(field, value) {
  const v = String(value || '').trim();
  if (v && !RULES[field].ok.test(v)) throw new Error(RULES[field].error);
  return v;
}

/** Monta a página. {{#x}}...{{/x}} só aparece se x existe; {{^x}}...{{/x}}, só se não existe. */
export function renderSite(origin = '') {
  const p = config.platform || {};
  // a configuração também pode ser editada como JSON: link fora do padrão não vai para a página
  const link = (f) => (RULES[f].ok.test(p[f] || '') ? p[f] : '');
  const vars = { nome: p.name || 'Gabanna Promos', origem: origin, grupo: link('groupUrl'), instagram: link('instagramUrl') };
  return fs.readFileSync(FILE, 'utf8')
    .replace(/\{\{([#^])(\w+)\}\}([\s\S]*?)\{\{\/\2\}\}/g, (_, kind, k, body) => ((kind === '#') === !!vars[k] ? body : ''))
    .replace(/\{\{(\w+)\}\}/g, (_, k) => esc(vars[k] ?? ''));
}
