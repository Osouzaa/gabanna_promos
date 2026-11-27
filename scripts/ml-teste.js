// Teste da API oficial do Mercado Livre com a SUA conta: npm run ml-teste
//
// 1) Na primeira vez, mostra um link de login. Você entra com sua conta do ML e autoriza.
// 2) O navegador vai para https://localhost:3000/ml/callback?code=... e mostra erro de página.
//    É normal: copie o endereço inteiro da barra do navegador e cole aqui.
// 3) O script testa cada parte da API e diz o que está liberado.
// O acesso fica salvo em data/ml-token.json (não compartilhe esse arquivo).
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN_FILE = path.join(ROOT, 'data', 'ml-token.json');
const REPORT_FILE = path.join(ROOT, 'data', 'ml-teste.txt');
const API = 'https://api.mercadolibre.com';

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')).mercadolivre || {};
const { clientId, clientSecret, redirectUri } = cfg;
if (!clientId || !clientSecret) {
  console.log(`
Falta configurar o aplicativo do Mercado Livre.

1. Abra https://developers.mercadolivre.com.br e entre com sua conta do ML.
2. Crie um aplicativo. Em "URI de redirect" coloque: ${redirectUri || 'https://localhost:3000/ml/callback'}
   Deixe PKCE desligado. Marque permissão de leitura.
3. Copie o Client ID e o Client Secret para o config.json, em "mercadolivre":
     "clientId": "...",
     "clientSecret": "..."
4. Rode de novo: npm run ml-teste
`);
  process.exit(1);
}

async function tokenRequest(params) {
  const res = await fetch(`${API}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`login falhou (${res.status}): ${json.message || json.error || JSON.stringify(json)}`);
  const tok = { ...json, expires_at: Date.now() + (json.expires_in - 60) * 1000 };
  fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(tok, null, 2));
  return tok;
}

async function login() {
  const url = `https://auth.mercadolivre.com.br/authorization?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}`;
  console.log('\n1) Abra este link no navegador e autorize com sua conta do Mercado Livre:\n');
  console.log(url);
  console.log('\n2) O navegador vai mostrar uma página de erro. É normal.');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question('   Copie o endereço inteiro da barra do navegador e cole aqui: ')).trim();
  rl.close();
  let code = answer;
  try {
    code = new URL(answer).searchParams.get('code') || answer;
  } catch {}
  if (!code) throw new Error('Não achei o "code" no endereço colado.');
  return tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
}

async function getToken() {
  if (fs.existsSync(TOKEN_FILE)) {
    const tok = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
    if (Date.now() < tok.expires_at) return tok;
    if (tok.refresh_token) {
      try {
        return await tokenRequest({ grant_type: 'refresh_token', refresh_token: tok.refresh_token });
      } catch (err) {
        console.log('Acesso salvo expirou, fazendo login de novo.', err.message);
      }
    }
  }
  return login();
}

const report = [];
function log(line = '') {
  console.log(line);
  report.push(line);
}

async function main() {
  const tok = await getToken();
  const call = async (p) => {
    const res = await fetch(API + p, { headers: { Authorization: `Bearer ${tok.access_token}`, Accept: 'application/json' } });
    let body = null;
    try {
      body = await res.json();
    } catch {}
    return { status: res.status, body };
  };
  const check = async (name, p, explain) => {
    const r = await call(p);
    const ok = r.status === 200;
    log(`${ok ? '✅' : '❌'} ${r.status}  ${name}`);
    log(`        ${p}`);
    if (ok && explain) log(`        ${explain(r.body)}`);
    if (!ok) log(`        ${r.body?.message || r.body?.error || ''}`);
    return ok ? r.body : null;
  };

  log(`Teste da API do Mercado Livre — ${new Date().toLocaleString('pt-BR')}`);
  log('');
  const me = await check('Sua conta', '/users/me', (b) => `logado como ${b.nickname}`);
  if (!me) throw new Error('O acesso não funcionou. Apague data/ml-token.json e rode de novo.');

  await check('Busca geral de produtos', '/sites/MLB/search?q=air%20fryer&limit=3', (b) => `${b.paging?.total} resultados`);
  await check('Busca no catálogo', '/products/search?status=active&site_id=MLB&q=air%20fryer&limit=3', (b) =>
    (b.results || []).map((x) => x.name).slice(0, 3).join(' | '),
  );
  await check('Tendências de busca', '/trends/MLB', (b) => (b || []).slice(0, 5).map((x) => x.keyword).join(', '));

  // Mais vendidos por categoria: a parte mais útil para achar ofertas sozinho.
  const cats = { MLB1051: 'Celulares', MLB1000: 'Eletrônicos', MLB1574: 'Casa', MLB1246: 'Beleza' };
  let sample = null;
  for (const [id, name] of Object.entries(cats)) {
    const b = await check(`Mais vendidos: ${name}`, `/highlights/MLB/category/${id}`, (b) => {
      const c = b.content || [];
      return `${c.length} produtos (${[...new Set(c.map((x) => x.type))].join(', ')})`;
    });
    sample ??= b?.content?.[0];
  }

  if (sample) {
    log('');
    log(`Detalhes do 1º mais vendido (${sample.id}, ${sample.type}):`);
    if (sample.type === 'PRODUCT') {
      await check('Dados do produto', `/products/${sample.id}`, (b) => b.name);
      await check('Preço do vendedor que ganha a vitrine', `/products/${sample.id}/items`, (b) => {
        const it = b.results?.[0];
        return it ? `R$ ${it.price}${it.original_price ? ` (antes R$ ${it.original_price})` : ''} — ${it.item_id}` : 'sem vendedor';
      });
    } else {
      await check('Dados do anúncio', `/items/${sample.id}`, (b) => `${b.title} — R$ ${b.price}${b.original_price ? ` (antes R$ ${b.original_price})` : ''}`);
      await check('Preço promocional', `/items/${sample.id}/sale_price`, (b) => `R$ ${b.amount}${b.regular_amount ? ` (antes R$ ${b.regular_amount})` : ''}`);
    }
  }

  log('');
  log('Me mande este resultado (está salvo em data/ml-teste.txt). Não mande o ml-token.json.');
  fs.writeFileSync(REPORT_FILE, report.join('\n') + '\n');
}

main().catch((err) => {
  console.error('\nErro:', err.message);
  process.exit(1);
});
