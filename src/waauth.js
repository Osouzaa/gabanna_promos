// Sessão do WhatsApp guardada no banco de dados (em vez da pasta auth/).
// Assim um deploy novo não pede para ler o QR Code de novo. Mesmo formato do
// useMultiFileAuthState do Baileys: cada "arquivo" vira a chave wa:<nome do arquivo>.
import fs from 'node:fs';
import path from 'node:path';
import { BufferJSON, initAuthCreds, proto } from 'baileys';
import { kvList, kvSet, kvDel, kvDelPrefix } from './store.js';
import { AUTH_DIR } from './paths.js';

const PREFIX = 'wa:';
const fixFileName = (file) => file?.replace(/\//g, '__')?.replace(/:/g, '-');
// O Baileys 7.2+ manda guardar um segredo por mensagem (para abrir votos de enquete, edições e
// reações). O robô não usa nada disso, e nos grupos de promoção encheria o banco sem limite.
const SKIP_TYPES = new Set(['message-secret']);
let cache = null; // nome do arquivo → JSON (texto)

async function loadCache() {
  if (cache) return cache;
  cache = new Map((await kvList(PREFIX)).map(({ k, v }) => [k.slice(PREFIX.length), v]));
  // primeira vez com banco: traz a sessão da pasta auth/ (não precisa ler o QR de novo)
  if (!cache.has('creds.json') && fs.existsSync(path.join(AUTH_DIR, 'creds.json'))) {
    for (const f of fs.readdirSync(AUTH_DIR)) {
      if (!f.endsWith('.json')) continue;
      const text = fs.readFileSync(path.join(AUTH_DIR, f), 'utf8');
      cache.set(f, text);
      kvSet(PREFIX + f, text);
    }
    console.log(`[wpp] sessão da pasta auth/ copiada para o banco (${cache.size} arquivos)`);
  }
  return cache;
}

function write(file, value) {
  const name = fixFileName(file);
  const text = JSON.stringify(value, BufferJSON.replacer);
  cache.set(name, text);
  kvSet(PREFIX + name, text);
}

function read(file) {
  const text = cache.get(fixFileName(file));
  return text ? JSON.parse(text, BufferJSON.reviver) : null;
}

function remove(file) {
  const name = fixFileName(file);
  cache.delete(name);
  kvDel(PREFIX + name);
}

export async function useDbAuthState() {
  await loadCache();
  const creds = read('creds.json') || initAuthCreds();
  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          for (const id of ids) {
            let value = read(`${type}-${id}.json`);
            if (type === 'app-state-sync-key' && value) value = proto.Message.AppStateSyncKeyData.fromObject(value);
            data[id] = value;
          }
          return data;
        },
        set: async (data) => {
          for (const category in data) {
            if (SKIP_TYPES.has(category)) continue;
            for (const id in data[category]) {
              const value = data[category][id];
              if (value) write(`${category}-${id}.json`, value);
              else remove(`${category}-${id}.json`);
            }
          }
        },
      },
    },
    saveCreds: async () => write('creds.json', creds),
  };
}

/** Apaga a sessão salva (desconectar e gerar QR novo). */
export async function wipeDbAuth() {
  cache = new Map();
  await kvDelPrefix(PREFIX);
  try {
    fs.rmSync(AUTH_DIR, { recursive: true, force: true, maxRetries: 3 });
  } catch {}
}
