import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Onde ficam os dados que precisam sobreviver a reinícios (config, sessão do WhatsApp, fila).
// Na hospedagem, aponte STORAGE_DIR para o disco persistente (ex.: Render Disk em /var/data).
export const STORAGE_DIR = process.env.STORAGE_DIR ? path.resolve(process.env.STORAGE_DIR) : ROOT;
export const CONFIG_FILE = path.join(STORAGE_DIR, 'config.json');
export const DATA_DIR = path.join(STORAGE_DIR, 'data');
export const AUTH_DIR = path.join(STORAGE_DIR, 'auth');
fs.mkdirSync(DATA_DIR, { recursive: true });

// Hospedagem (Render etc.): arquivos privados que não vão para o GitHub ficam em "Secret Files"
// (/etc/secrets). Ao iniciar, copia para o lugar certo se ainda não existirem.
const SECRETS_DIR = process.env.SECRETS_DIR || '/etc/secrets';
const SECRET_FILES = {
  'config.json': CONFIG_FILE,
  'ml-gerador.txt': path.join(DATA_DIR, 'ml-gerador.txt'),
};
for (const [name, dest] of Object.entries(SECRET_FILES)) {
  const src = path.join(SECRETS_DIR, name);
  try {
    if (!fs.existsSync(src) || fs.existsSync(dest)) continue;
    fs.copyFileSync(src, dest);
    fs.chmodSync(dest, 0o600);
    console.log(`[secrets] ${name} carregado de ${SECRETS_DIR}`);
  } catch (err) {
    console.error(`[secrets] não copiou ${name}:`, err.message);
  }
}
