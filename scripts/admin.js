// Cria o administrador do painel (ou troca a senha dele): npm run admin
//
// Pergunta o e-mail e a senha (a senha não aparece enquanto você digita). Roda no PowerShell, na
// pasta do projeto, com o painel ligado ou desligado: ele pega o novo acesso na hora do login.
// Fala com o mesmo banco do painel (pasta data/ ou DATABASE_URL), então na hospedagem rode pelo
// terminal do serviço. Sem terminal interativo, use as variáveis ADMIN_EMAIL e ADMIN_PASSWORD.
import readline from 'node:readline';
import { initStore, closeStore, flush } from '../src/store.js';
import { initAuth, saveAdmin, listUsers } from '../src/auth.js';

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    process.stdout.write(question);
    if (hidden) rl._writeToOutput = (s) => (/[\r\n]/.test(s) ? process.stdout.write('\n') : undefined); // não mostra nada enquanto digita
    rl.question('', (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function main() {
  await initStore();
  await initAuth();
  let email = process.env.ADMIN_EMAIL;
  let password = process.env.ADMIN_PASSWORD;
  if (!email || !password) {
    if (!process.stdin.isTTY) throw new Error('Rode no PowerShell (npm run admin) ou defina ADMIN_EMAIL e ADMIN_PASSWORD.');
    const existing = listUsers().filter((u) => u.role === 'admin');
    if (existing.length) console.log(`Administradores atuais: ${existing.map((u) => u.name).join(', ')}\nUse um desses e-mails para trocar a senha, ou outro para criar mais um administrador.\n`);
    email = await ask('E-mail do administrador: ');
    password = await ask('Senha (8+ caracteres, não aparece enquanto você digita): ', { hidden: true });
    if (password !== (await ask('Repita a senha: ', { hidden: true }))) throw new Error('As senhas não são iguais');
  }
  const u = saveAdmin(email, password);
  await flush();
  console.log(`\nPronto: ${u.name} é administrador. Abra o painel e entre com esse e-mail e a senha que você acabou de criar.`);
}

try {
  await main();
} catch (err) {
  console.error(`\nNão deu certo: ${err.message}`);
  process.exitCode = 1;
}
await closeStore();
process.exit(process.exitCode || 0);
