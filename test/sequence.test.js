// Sequência de lojas: ordem, lojas sem oferta, reinício e validação.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-seq-'));
process.env.STORAGE_DIR = dir;
process.env.SECRETS_DIR = path.join(dir, 'x');
delete process.env.DATABASE_URL;
const { initStore, closeStore, flush } = await import('../src/store.js');
const { config } = await import('../src/config.js');
const S = await import('../src/sequence.js');
const db = await import('../src/db.js');
const { pickNext, outgoingQueue } = await import('../src/scheduler.js');
await initStore();
test.after(async () => {
  await closeStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

const SH = 'Shopee';
const ML = 'Mercado Livre';
const steps = [{ store: SH, count: 3 }, { store: ML, count: 5 }];
const make = (store, n, extra) => Array.from({ length: n }, (_, i) => ({ id: `${store}${i}`, store, ...extra }));
const look = (list) => list.map((o) => ({ [SH]: 'S', [ML]: 'M', Amazon: 'A' })[o.store]).join('');
const start = { i: 0, n: 0 };

test('3 Shopee, 5 Mercado Livre e recomeça, mesmo com a Shopee toda na frente da fila', () => {
  const list = [...make(SH, 10), ...make(ML, 10)];
  const r = S.orderBySequence(list, steps, start);
  assert.equal(look(r), 'SSSMMMMMSSSMMMMMSSSS');
  assert.deepEqual(r.slice(0, 3).map((o) => o.id), [`${SH}0`, `${SH}1`, `${SH}2`], 'mantém a ordem dentro da loja');
  assert.equal(new Set(r).size, list.length, 'não perde nem repete oferta');
  assert.equal(look(S.orderBySequence(list, steps, { i: 1, n: 3 })), 'MMSSSMMMMMSSSMMMSSSS');
});

test('loja sem oferta é pulada, loja de fora vai por último e as suas passam na frente', () => {
  assert.equal(look(S.orderBySequence(make(SH, 5), steps, { i: 1, n: 2 })), 'SSSSS');
  assert.equal(look(S.orderBySequence([...make('Amazon', 2), ...make(ML, 1), ...make(SH, 1)], steps, start)), 'SMAA');
  const r = S.orderBySequence([...make(ML, 1, { pinnedAt: 1 }), ...make(SH, 4), ...make(ML, 1)], steps, start);
  assert.equal(look(r), 'MSSSMS');
  assert.deepEqual(S.orderBySequence([], steps, start), []);
});

test('a mesma loja pode aparecer em mais de uma etapa', () => {
  const s = [{ store: SH, count: 1 }, { store: ML, count: 2 }, { store: SH, count: 2 }];
  assert.equal(look(S.orderBySequence([...make(SH, 6), ...make(ML, 4)], s, start)), 'SMMSSSMMSS');
});

test('robô: cada post anda a rodada como a tela mostrou e continua depois de reiniciar', async () => {
  const add = (store, n) => db.enqueue({ key: `${store}:${n}`, store, title: `${store} ${n}`, link: `https://x.com/${n}`, clone: true });
  for (let n = 0; n < 8; n++) add(SH, n);
  for (let n = 0; n < 8; n++) add(ML, n);
  config.posting.sequence = { enabled: true, steps };
  S.restartSequence();
  const shown = outgoingQueue().map((o) => o.id);
  const out = [];
  for (let k = 0; k < 16; k++) {
    if (k === 5) {
      await flush();
      await S.initSequence();
      assert.deepEqual(S.sequencePosition(), { i: 1, n: 2 });
    }
    const o = pickNext();
    out.push(o);
    db.removeFromQueue(o.id);
    S.countPosted(o.store);
  }
  assert.equal(look(out), 'SSSMMMMMSSSMMMSS');
  assert.deepEqual(out.map((o) => o.id), shown);
  assert.equal(pickNext(), undefined);
  config.posting.sequence = { enabled: false, steps };
  assert.deepEqual(S.activeSteps(), []);
});

test('valida o que vem do painel e ignora configuração quebrada', () => {
  assert.deepEqual(S.parseSequence({ enabled: true, steps: [{ store: SH, count: '3' }] }), { enabled: true, steps: [{ store: SH, count: 3 }] });
  for (const bad of [{ store: SH, count: 0 }, { store: SH, count: 1.5 }, { store: SH, count: 51 }, { store: 'Loja X', count: 1 }, null])
    assert.throws(() => S.parseSequence({ enabled: true, steps: [bad] }), /quantidade/);
  assert.throws(() => S.parseSequence({ enabled: true, steps: [] }), /pelo menos uma/);
  assert.throws(() => S.parseSequence({ steps: Array(13).fill({ store: SH, count: 1 }) }), /no máximo/);
  config.posting.sequence = { enabled: true, steps: [{ store: 'x' }, null] };
  assert.deepEqual(S.activeSteps(), []);
  config.posting.sequence = { enabled: true, steps: 'oi' };
  assert.deepEqual(S.activeSteps(), []);
});
