// Arquivos do painel com versão no endereço (/assets/v-<versão>/...). O servidor fica longe (cada
// ida e volta leva mais de 100 ms), então o navegador guarda tudo e só baixa de novo quando muda.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import sharp from 'sharp';
import { ROOT } from './paths.js';
import { MEDIA_DIR } from './media.js';

const PUBLIC = path.join(ROOT, 'public');
const DIR = path.join(PUBLIC, 'assets');

function hashDir(dir, h = crypto.createHash('sha256')) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) hashDir(p, h);
    else h.update(f.name).update(fs.readFileSync(p));
  }
  return h;
}
// no PC (sem PORT) os arquivos podem mudar com o painel ligado: aí não guarda nada
const BUILD = process.env.PORT ? hashDir(DIR).digest('hex').slice(0, 10) : null;

/** Aponta os /assets/ de uma página para a versão atual. */
export const withVersion = (html) => (BUILD ? html.replaceAll('"/assets/', `"/assets/v-${BUILD}/`) : html);

const pages = new Map();
export function sendPage(res, file) {
  let html = pages.get(file);
  if (!html) {
    html = withVersion(fs.readFileSync(path.join(PUBLIC, file), 'utf8'));
    if (BUILD) pages.set(file, html);
  }
  res.set('Cache-Control', 'no-cache').type('html').send(html);
}

const serve = express.static(DIR, {
  setHeaders: (res) => res.set('Cache-Control', res.locals.immutable ? 'public, max-age=31536000, immutable' : 'no-cache'),
});
export function assets(req, res, next) {
  // painel aberto durante uma atualização ainda pede a versão antiga: recebe a atual, sem guardar
  const m = req.url.match(/^\/v-([0-9a-f]{10})(\/.*)$/);
  if (m) {
    req.url = m[2];
    res.locals.immutable = m[1] === BUILD;
  }
  serve(req, res, next);
}

/** Miniatura das fotos nas listas: a original tem até 1280 px e aparece em 72. */
export async function thumbRoute(req, res) {
  const file = path.join(MEDIA_DIR, path.basename(req.params.name));
  try {
    const buf = await sharp(file).resize(480, 480, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 74 }).toBuffer();
    res.set('Cache-Control', 'private, max-age=86400').type('webp').send(buf);
  } catch {
    if (!res.headersSent) res.status(404).end();
  }
}
