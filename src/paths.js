import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = path.join(ROOT, 'data');
export const AUTH_DIR = path.join(ROOT, 'auth');

// Hospedagem (Render etc.): arquivos privados que não vão para o GitHub ficam em "Secret Files"
// (/etc/secrets). Ao iniciar, copia para o lugar certo se ainda não existirem.
const SECRETS_DIR = process.env.SECRETS_DIR || '/etc/secrets';
const SECRET_FILES = {
  'config.json': path.join(ROOT, 'config.json'),
  'ml-gerador.txt': path.join(DATA_DIR, 'ml-gerador.txt'),
};
for (const [name, dest] of Object.entries(SECRET_FILES)) {
  const src = path.join(SECRETS_DIR, name);
  try {
    if (!fs.existsSync(src) || fs.existsSync(dest)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    fs.chmodSync(dest, 0o600);
    console.log(`[secrets] ${name} carregado de ${SECRETS_DIR}`);
  } catch (err) {
    console.error(`[secrets] não copiou ${name}:`, err.message);
  }
}
