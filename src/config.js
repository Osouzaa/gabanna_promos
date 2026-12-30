// Configuração da plataforma. Fica no banco de dados (chave "config"); o config.json só é
// lido na primeira vez, para migrar o que você já tinha. Tudo se ajusta pelo painel.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, CONFIG_FILE } from './paths.js';
import { kvGet, kvSet, isReady } from './store.js';

const EXAMPLE_FILE = path.join(ROOT, 'config.example.json');

// Junta o config do usuário com os padrões, para opções novas aparecerem sem apagar nada.
function merge(defaults, user) {
  // cópia funda: sem isso a config divide objetos com DEFAULTS e qualquer alteração no lugar os muda também
  const out = structuredClone(defaults);
  for (const [k, v] of Object.entries(user || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && defaults[k] && typeof defaults[k] === 'object' && !Array.isArray(defaults[k]) ? merge(defaults[k], v) : v;
  }
  return out;
}

export const DEFAULTS = JSON.parse(fs.readFileSync(EXAMPLE_FILE, 'utf8'));
const fileConfig = fs.existsSync(CONFIG_FILE) ? JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) : {};
// objeto único: os módulos guardam a referência, então ele é sempre alterado no lugar
export const config = merge(DEFAULTS, fileConfig);

function applyTimezone() {
  // Horário de postagem segue o fuso configurado, mesmo num servidor em UTC.
  if (config.timezone) process.env.TZ = config.timezone;
}
applyTimezone();

/** Ao ligar, depois do banco: carrega a config do banco, ou migra o config.json para ele. */
export async function loadConfig() {
  const saved = await kvGet('config');
  if (saved) {
    const next = merge(DEFAULTS, saved);
    for (const k of Object.keys(config)) delete config[k];
    Object.assign(config, next);
    applyTimezone();
  } else {
    if (fs.existsSync(CONFIG_FILE)) console.log('[config] config.json copiado para o banco de dados');
    saveConfig();
  }
}

export function saveConfig() {
  applyTimezone();
  if (isReady()) return kvSet('config', config);
  // sem banco (testes, scripts): mantém o comportamento antigo
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
  } catch (err) {
    console.error('[config] não salvou o config.json:', err.message);
  }
}

/** Substitui a config inteira (editor avançado do painel), mantendo os padrões. */
export function replaceConfig(next) {
  const merged = merge(DEFAULTS, next);
  for (const k of Object.keys(config)) delete config[k];
  Object.assign(config, merged);
  saveConfig();
}
