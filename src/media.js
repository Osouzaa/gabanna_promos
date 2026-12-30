// Fotos das ofertas: existem só até o post sair (ou a oferta vencer) e entram já reduzidas.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { DATA_DIR } from './paths.js';

export const MEDIA_DIR = path.join(DATA_DIR, 'media');
fs.mkdirSync(MEDIA_DIR, { recursive: true });

// cada foto passa uma vez só: guardar resultados em memória não ajuda e ocupa RAM
sharp.cache(false);

const MAX_SIDE = 1280; // o card usa 1080: mais que isso é espaço jogado fora

/** Grava a foto reduzida em JPEG e devolve o caminho. Se não der para reduzir, guarda como veio. */
export async function saveMedia(name, buf) {
  const file = path.join(MEDIA_DIR, `${path.basename(name)}.jpg`);
  let out = buf;
  try {
    out = await sharp(buf).rotate().resize(MAX_SIDE, MAX_SIDE, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }).jpeg({ quality: 88 }).toBuffer();
  } catch (err) {
    console.error('[foto] não reduziu:', err.message);
  }
  fs.writeFileSync(file, out);
  return file;
}
