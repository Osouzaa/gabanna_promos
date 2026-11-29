import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './paths.js';

const CONFIG_FILE = path.join(ROOT, 'config.json');
const EXAMPLE_FILE = path.join(ROOT, 'config.example.json');

if (!fs.existsSync(CONFIG_FILE)) {
  fs.copyFileSync(EXAMPLE_FILE, CONFIG_FILE);
  console.log('config.json criado a partir do config.example.json — edite com seus dados.');
}

// Junta o config do usuário com os padrões, para opções novas aparecerem sem apagar nada.
function merge(defaults, user) {
  const out = { ...defaults };
  for (const [k, v] of Object.entries(user)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && defaults[k] ? merge(defaults[k], v) : v;
  }
  return out;
}

const defaults = JSON.parse(fs.readFileSync(EXAMPLE_FILE, 'utf8'));
export const config = merge(defaults, JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')));

export function saveConfig() {
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
  } catch (err) {
    // na hospedagem o config.json pode vir somente-leitura (Secret File): segue com o que está em memória
    console.error('[config] não salvou o config.json:', err.message);
  }
}

saveConfig(); // grava as opções novas no config.json do usuário

// Horário de postagem segue o fuso configurado, mesmo numa VPS em UTC.
if (config.timezone) process.env.TZ = config.timezone;
