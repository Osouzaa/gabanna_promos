// Banco de dados da plataforma.
//   DATABASE_URL definido → PostgreSQL (produção: Render, Railway, Supabase, Neon...)
//   sem DATABASE_URL      → SQLite embutido em data/gabanna.db (no seu PC, sem instalar nada)
//
// O robô trabalha com os dados em memória (rápido e síncrono) e grava no banco em segundo
// plano: as escritas são agrupadas e saem em ordem. Antes de desligar, `flush()` espera tudo.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.js';

let driver = null; // { kind, query(sql, params) → rows, exec(sql) }
export const storeInfo = { kind: null, ready: false, error: null, writes: 0, failures: 0, lastError: null };

const JSON_T = { postgres: 'jsonb', sqlite: 'text' };
const BYTES_T = { postgres: 'bytea', sqlite: 'blob' };
const SERIAL = { postgres: 'bigserial primary key', sqlite: 'integer primary key autoincrement' };

function schema(kind) {
  const J = JSON_T[kind];
  return [
    `create table if not exists kv (k text primary key, v ${J} not null, updated_at bigint not null)`,
    `create table if not exists offers (
      id text primary key, status text not null, store text, title text, price double precision,
      old_price double precision, coupon text, origin text, link text, created_at bigint not null,
      updated_at bigint not null, posted_at bigint, data ${J} not null)`,
    'create index if not exists offers_status_idx on offers (status, created_at)',
    'create index if not exists offers_posted_idx on offers (posted_at)',
    'create index if not exists offers_recent_idx on offers ((coalesce(posted_at, updated_at)))',
    `create table if not exists events (id ${SERIAL[kind]}, at bigint not null, type text not null,
      level text not null, message text not null, data ${J})`,
    'create index if not exists events_at_idx on events (at)',
    `create table if not exists files (name text primary key, data ${BYTES_T[kind]} not null, updated_at bigint not null)`,
  ];
}

async function openPostgres(url) {
  const { default: pg } = await import('pg');
  // sem SSL: banco no próprio PC, rede interna da hospedagem (Render "dpg-...", Railway ".internal")
  // ou quando o endereço pede (sslmode=disable). Fora isso, SSL sem checar o certificado.
  let local = /sslmode=disable/.test(url);
  try {
    const h = new URL(url).hostname;
    local ||= /^(localhost|127\.0\.0\.1)$/.test(h) || !h.includes('.') || h.endsWith('.internal');
  } catch {}
  const pool = new pg.Pool({
    connectionString: url,
    max: 3, // cada conexão ocupa memória no servidor do banco; o robô grava em fila
    ssl: process.env.PGSSL === 'off' || local ? false : { rejectUnauthorized: false },
  });
  pool.on('error', (err) => console.error('[banco] conexão do Postgres caiu:', err.message));
  const toPg = (sql) => {
    let i = 0;
    return sql.replace(/\?/g, () => `$${++i}`);
  };
  return {
    kind: 'postgres',
    query: async (sql, params = []) => (await pool.query(toPg(sql), params)).rows,
    exec: async (sql) => pool.query(sql),
    close: () => pool.end(),
  };
}

async function openSqlite(file) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec('pragma journal_mode = wal; pragma synchronous = normal; pragma busy_timeout = 5000;');
  db.function('sem_acento', { deterministic: true }, (s) => plain(s));
  return {
    kind: 'sqlite',
    query: async (sql, params = []) => {
      const st = db.prepare(sql);
      return /^\s*(select|with)|returning/i.test(sql) ? st.all(...params) : (st.run(...params), []);
    },
    exec: async (sql) => db.exec(sql),
    close: () => db.close(),
  };
}

export async function initStore() {
  const url = process.env.DATABASE_URL;
  try {
    driver = url ? await openPostgres(url) : await openSqlite(path.join(DATA_DIR, 'gabanna.db'));
    for (const sql of schema(driver.kind)) await driver.exec(sql);
    Object.assign(storeInfo, { kind: driver.kind, ready: true, error: null });
    console.log(`[banco] ${driver.kind === 'postgres' ? 'PostgreSQL' : `SQLite (${path.join(DATA_DIR, 'gabanna.db')})`} pronto`);
  } catch (err) {
    storeInfo.error = err.message;
    throw new Error(`Não abri o banco de dados (${url ? 'PostgreSQL' : 'SQLite'}): ${err.message}`);
  }
}

export const isReady = () => !!driver;
// PostgreSQL (jsonb) já devolve o valor decodificado; só o SQLite guarda o JSON como texto.
const parse = (v) => (driver?.kind === 'sqlite' && typeof v === 'string' ? JSON.parse(v) : v);
const enc = (v) => JSON.stringify(v);

// ---- Fila de escrita -----------------------------------------------------------------
// Escritas na mesma chave são juntadas: só a última vale (a sessão do WhatsApp muda muito).
const pending = new Map();
let flushing = null;
let timer = null;

function schedule(key, fn) {
  if (!driver) return; // testes e scripts sem banco
  pending.delete(key); // vai para o fim: mantém a ordem da última escrita
  pending.set(key, fn);
  timer ??= setTimeout(() => {
    timer = null;
    flush();
  }, 150);
}

export function flush() {
  if (flushing) return flushing.then(() => (pending.size ? flush() : undefined));
  if (!pending.size || !driver) return Promise.resolve();
  const batch = [...pending.values()];
  pending.clear();
  flushing = (async () => {
    for (const fn of batch) {
      try {
        await fn();
        storeInfo.writes++;
      } catch (err) {
        storeInfo.failures++;
        storeInfo.lastError = { message: err.message, at: Date.now() };
        console.error('[banco] falhou gravar:', err.message);
      }
    }
  })().finally(() => {
    flushing = null;
  });
  return flushing.then(() => (pending.size ? flush() : undefined));
}

// ---- Chave/valor (config, sessão do WhatsApp, contadores) ------------------------------
export async function kvGet(k) {
  if (!driver) return undefined;
  const [row] = await driver.query('select v from kv where k = ?', [k]);
  return row ? parse(row.v) : undefined;
}

export async function kvList(prefix) {
  if (!driver) return [];
  const rows = await driver.query("select k, v from kv where k like ? escape '\\'", [`${prefix.replace(/[%_]/g, '\\$&')}%`]);
  return rows.map((r) => ({ k: r.k, v: parse(r.v) }));
}

export function kvSet(k, v) {
  const json = enc(v); // fotografa o valor agora (o objeto pode mudar até gravar)
  schedule(`kv:${k}`, () =>
    driver.query('insert into kv (k, v, updated_at) values (?, ?, ?) on conflict (k) do update set v = excluded.v, updated_at = excluded.updated_at', [k, json, Date.now()]),
  );
}

export function kvDel(k) {
  schedule(`kv:${k}`, () => driver.query('delete from kv where k = ?', [k]));
}

export async function kvDelPrefix(prefix) {
  if (!driver) return;
  await flush();
  await driver.query("delete from kv where k like ? escape '\\'", [`${prefix.replace(/[%_]/g, '\\$&')}%`]);
}

// ---- Ofertas (fila, aprovação, barradas, histórico) ---------------------------------------
/**
 * status: pending (esperando aprovação) · queued · blocked · posted · failed · rejected · expired · removed
 */
export function saveOffer(offer, status) {
  const row = [
    offer.id, status, offer.store || null, String(offer.title || '').slice(0, 300), offer.price ?? null, offer.oldPrice ?? null,
    offer.coupon || null, offer.radar ? 'radar' : offer.webhook ? 'webhook' : offer.clone ? 'grupo' : offer.manual ? 'painel' : 'busca', offer.link || null,
    offer.createdAt || Date.now(), Date.now(), offer.postedAt || null, enc({ ...offer, status }),
  ];
  schedule(`offer:${offer.id}`, () =>
    driver.query(
      `insert into offers (id, status, store, title, price, old_price, coupon, origin, link, created_at, updated_at, posted_at, data)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (id) do update set status = excluded.status, store = excluded.store, title = excluded.title,
         price = excluded.price, old_price = excluded.old_price, coupon = excluded.coupon, origin = excluded.origin,
         link = excluded.link, updated_at = excluded.updated_at, posted_at = excluded.posted_at, data = excluded.data`,
      row,
    ),
  );
}

export async function loadOffers(statuses, limit = 5000) {
  if (!driver) return [];
  const marks = statuses.map(() => '?').join(',');
  const rows = await driver.query(`select data from offers where status in (${marks}) order by coalesce(posted_at, created_at) desc limit ?`, [...statuses, limit]);
  return rows.map((r) => parse(r.data));
}

/** Uma oferta pelo id (catálogo), ou null. */
export async function loadOffer(id) {
  if (!driver) return null;
  const [r] = await driver.query('select data, status from offers where id = ?', [String(id)]);
  return r ? { ...parse(r.data), status: r.status } : null;
}

export async function countOffers() {
  if (!driver) return 0;
  const [r] = await driver.query('select count(*) as n from offers');
  return Number(r.n);
}

// busca sem diferenciar acento nem maiúscula: "tenis" acha "Tênis"
const ACC = 'áàâãäéèêëíìîïóòôõöúùûüçñ';
const ASC = 'aaaaaeeeeiiiiooooouuuucn';
const plain = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const plainSql = (col) => (driver.kind === 'sqlite' ? `sem_acento(${col})` : `translate(lower(${col}), '${ACC}${ACC.toUpperCase()}', '${ASC}${ASC}')`);
const SORTS = {
  preco: 'price asc nulls last',
  desconto: 'case when old_price > price and price > 0 then 1 - price / old_price end desc nulls last',
};

/** Catálogo de produtos: busca no banco (nome, loja e cupom), com filtros, ordem e paginação. */
export async function searchOffers({ q = '', status = '', store = '', origin = '', sort = '', page = 1, pageSize = 24 } = {}) {
  if (!driver) return { items: [], total: 0 };
  const where = [];
  const params = [];
  if (status) {
    const list = status.split(',');
    where.push(`status in (${list.map(() => '?').join(',')})`);
    params.push(...list);
  }
  if (store) {
    where.push('store = ?');
    params.push(store);
  }
  if (origin) {
    where.push('origin = ?');
    params.push(origin);
  }
  // cada palavra precisa aparecer, em qualquer ordem
  for (const w of plain(q).split(/\s+/).filter(Boolean).slice(0, 8)) {
    where.push(`${plainSql("coalesce(title, '') || ' ' || coalesce(store, '') || ' ' || coalesce(coupon, '')")} like ? escape '\\'`);
    params.push(`%${w.replace(/[\\%_]/g, '\\$&')}%`);
  }
  const w = where.length ? `where ${where.join(' and ')}` : '';
  await flush(); // o que acabou de mudar já aparece
  const order = Object.hasOwn(SORTS, sort) ? `${SORTS[sort]}, ` : '';
  const [[{ n }], rows] = await Promise.all([
    driver.query(`select count(*) as n from offers ${w}`, params),
    driver.query(`select data from offers ${w} order by ${order}coalesce(posted_at, updated_at) desc limit ? offset ?`, [...params, pageSize, (page - 1) * pageSize]),
  ]);
  return { items: rows.map((r) => parse(r.data)), total: Number(n) };
}

/** Quantas ofertas por status e por loja (filtros do catálogo). */
export async function offerFacets() {
  if (!driver) return { status: {}, store: {} };
  const [byStatus, byStore] = await Promise.all([
    driver.query('select status, count(*) as n from offers group by status'),
    driver.query("select store, count(*) as n from offers where status = 'posted' group by store"),
  ]);
  return {
    status: Object.fromEntries(byStatus.map((r) => [r.status, Number(r.n)])),
    store: Object.fromEntries(byStore.map((r) => [r.store || 'Outra', Number(r.n)])),
  };
}

/** Apaga do banco o que é velho demais para importar (rejeitadas, vencidas, removidas). */
export async function pruneOffers(days = 90) {
  if (!driver) return;
  const before = Date.now() - days * 86400e3;
  await driver.query("delete from offers where status in ('rejected', 'expired', 'removed', 'blocked') and updated_at < ?", [before]);
  await driver.query("delete from offers where status in ('posted', 'failed') and posted_at < ?", [Date.now() - 365 * 86400e3]);
  await driver.query('delete from events where at < ?', [Date.now() - 30 * 86400e3]);
}

// ---- Eventos (atividade do painel e entregas de webhook) -----------------------------------
export function saveEvent(e) {
  schedule(`event:${e.at}:${Math.random()}`, () =>
    driver.query('insert into events (at, type, level, message, data) values (?, ?, ?, ?, ?)', [e.at, e.type, e.level, e.message, enc(e.data ?? null)]),
  );
}

export async function loadEvents({ limit = 50, type = '' } = {}) {
  if (!driver) return [];
  const rows = type
    ? await driver.query('select * from events where type like ? order by id desc limit ?', [`${type}%`, limit])
    : await driver.query('select * from events order by id desc limit ?', [limit]);
  return rows.map((r) => ({ id: Number(r.id), at: Number(r.at), type: r.type, level: r.level, message: r.message, data: parse(r.data) }));
}

/** Linha do tempo de uma oferta, da mais antiga para a mais nova. */
export async function loadOfferEvents(id) {
  if (!driver) return [];
  const field = driver.kind === 'sqlite' ? "json_extract(data, '$.id')" : "data->>'id'";
  const rows = await driver.query(`select * from events where ${field} = ? order by id limit 200`, [String(id)]);
  return rows.map((r) => ({ id: Number(r.id), at: Number(r.at), type: r.type, level: r.level, message: r.message, data: parse(r.data) }));
}

// ---- Arquivos pequenos (login do gerador do ML, fotos das ofertas da fila) ------------------
// Na hospedagem o disco é apagado a cada deploy: o banco guarda uma cópia.
export function saveFile(name, buf) {
  schedule(`file:${name}`, () =>
    driver.query('insert into files (name, data, updated_at) values (?, ?, ?) on conflict (name) do update set data = excluded.data, updated_at = excluded.updated_at', [name, buf, Date.now()]),
  );
}

export function deleteFile(name) {
  schedule(`file:${name}`, () => driver.query('delete from files where name = ?', [name]));
}

export async function listFiles(prefix) {
  if (!driver) return [];
  await flush();
  return (await driver.query('select name from files where name like ?', [`${prefix}%`])).map((r) => r.name);
}

export async function loadFile(name) {
  if (!driver) return null;
  const [row] = await driver.query('select data from files where name = ?', [name]);
  return row ? Buffer.from(row.data) : null;
}

/** Arquivo no disco espelhado no banco: grava os dois. */
export function persistFile(file) {
  try {
    saveFile(path.basename(file), fs.readFileSync(file));
  } catch (err) {
    console.error('[banco] não copiou o arquivo', path.basename(file), err.message);
  }
}

/** Ao ligar: traz do banco os arquivos que sumiram do disco (deploy novo). */
export async function restoreFile(file) {
  if (fs.existsSync(file)) {
    // primeira vez com banco: sobe a cópia do disco
    if (driver && !(await loadFile(path.basename(file)))) persistFile(file);
    return false;
  }
  const buf = await loadFile(path.basename(file));
  if (!buf) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf, { mode: 0o600 });
  return true;
}

// ---- Backup: tudo o que é seu, menos a sessão do WhatsApp e a senha do painel ---------------------
export const BACKUP_FORMAT = 'gabanna-backup';
const BACKUP_FILE_MAX = 200 * 1024; // arquivos maiores (fotos) ficam de fora: são refeitos sozinhos
const BACKUP_FILES_TOTAL = 6 * 1024 * 1024;

/** Fotografia do banco para download. Contém segredos (tokens, chaves): guardar com cuidado. */
export async function dumpAll({ events = 1000 } = {}) {
  if (!driver) throw new Error('banco indisponível');
  await flush();
  const kv = {};
  for (const r of await driver.query('select k, v from kv order by k')) {
    if (r.k.startsWith('wa:') || r.k.startsWith('auth:')) continue; // sessão do WhatsApp e login: nunca saem
    kv[r.k] = parse(r.v);
  }
  const offers = (await driver.query('select data, status from offers order by created_at')).map((r) => ({ ...parse(r.data), status: r.status }));
  const evs = (await driver.query('select at, type, level, message, data from events order by id desc limit ?', [events])).reverse().map((r) => ({ at: Number(r.at), type: r.type, level: r.level, message: r.message, data: parse(r.data) }));
  const files = {};
  let skipped = 0;
  let total = 0;
  for (const r of await driver.query('select name, data from files order by name')) {
    const buf = Buffer.from(r.data);
    if (buf.length > BACKUP_FILE_MAX || total + buf.length > BACKUP_FILES_TOTAL) {
      skipped++;
      continue;
    }
    total += buf.length;
    files[r.name] = buf.toString('base64');
  }
  return { format: BACKUP_FORMAT, version: 1, exportedAt: Date.now(), kind: driver.kind, kv, offers, events: evs, files, skippedFiles: skipped };
}

/** Confere o arquivo antes de gravar qualquer coisa. Devolve um resumo ou lança erro com o motivo. */
export function checkBackup(b) {
  if (!b || typeof b !== 'object' || b.format !== BACKUP_FORMAT) throw new Error('Esse arquivo não é um backup da plataforma');
  if (b.version !== 1) throw new Error(`Versão de backup desconhecida (${b.version})`);
  if (!b.kv || typeof b.kv !== 'object' || Array.isArray(b.kv)) throw new Error('Backup sem a seção de configuração');
  if (!b.kv.config || !Array.isArray(b.kv.config.posting?.groups) || !Array.isArray(b.kv.config.clone?.sourceGroups)) throw new Error('Backup sem configuração válida (grupos de envio e de origem)');
  const bad = Object.keys(b.kv).find((k) => k.startsWith('wa:') || k.startsWith('auth:'));
  if (bad) throw new Error(`Chave não permitida no backup: ${bad}`);
  const offers = Array.isArray(b.offers) ? b.offers : [];
  if (offers.some((o) => !o || !o.id || !o.status)) throw new Error('Backup com ofertas sem id ou status');
  return { kv: Object.keys(b.kv).length, offers: offers.length, events: Array.isArray(b.events) ? b.events.length : 0, files: Object.keys(b.files || {}).length };
}

/** Grava o backup por cima do que existe (mesma chave/oferta = substitui; o resto fica). */
export async function restoreAll(b) {
  const summary = checkBackup(b);
  for (const [k, v] of Object.entries(b.kv)) kvSet(k, v);
  for (const o of b.offers || []) saveOffer(o, o.status);
  for (const e of b.events || []) saveEvent(e);
  for (const [name, b64] of Object.entries(b.files || {})) saveFile(path.basename(name), Buffer.from(b64, 'base64'));
  await flush();
  return summary;
}

export async function closeStore() {
  await flush();
  try {
    await driver?.close();
  } catch {}
}
