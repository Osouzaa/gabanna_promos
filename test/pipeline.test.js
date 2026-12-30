// Valida cupom, modelo do post e o caminho de uma mensagem até a fila, sem WhatsApp nem internet.
// Usa uma pasta temporária: não toca no seu config.json nem na sua fila.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-test-'));
process.env.STORAGE_DIR = dir;
process.env.SECRETS_DIR = path.join(dir, 'sem-segredos');
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
  amazon: { tag: 'teste-20' },
  couponRules: {
    mine: { Amazon: 'MEU10' },
    replace: ['JOAO10'],
    remove: ['TURBO99'],
    keep: ['PUBLICO5'],
    stores: { Amazon: { unknown: 'keep', exclusiveWords: ['acelera'] } },
  },
}));

const { config } = await import('../src/config.js');
const { applyCouponRules, setCouponInText, parseCouponNotice } = await import('../src/coupons.js');
const { processText } = await import('../src/clone.js');
const { formatOffer, renderTemplate, shortTitle } = await import('../src/format.js');

const LINK = 'https://www.amazon.com.br/dp/B0ABCDEF12?tag=outro-20';
const msg = (coupon, extra = '') => `Fone Bluetooth XYZ\n\nDe R$ 200,00 por R$ 120,00${extra}\n${coupon ? `Use o cupom: ${coupon}\n` : ''}\n${LINK}`;

test('cupom público ou sem regra continua; o seu também', () => {
  for (const code of ['PUBLICO5', 'NOVIDADE7', 'MEU10']) {
    const r = applyCouponRules(`cupom: ${code}`, 'Amazon');
    assert.deepEqual(r.coupons, [code]);
  }
});

test('cupom de outro afiliado vira o seu; sem cupom seu na loja, sai', () => {
  assert.equal(applyCouponRules('cupom: JOAO10', 'Amazon').text, 'cupom: MEU10');
  assert.equal(applyCouponRules('cupom: JOAO10', 'Shopee').text, '');
});

test('programa exclusivo sai, pela lista ou pela palavra na linha', () => {
  assert.equal(applyCouponRules('Oferta\ncupom: TURBO99', 'Amazon').text, 'Oferta');
  assert.equal(applyCouponRules('Oferta\ncupom acelera: ABCD12', 'Amazon').text, 'Oferta');
});

test('marca quando o preço dependia do cupom removido', () => {
  assert.equal(applyCouponRules('R$ 50 com cupom TURBO99', 'Amazon').priceLost, true);
  assert.equal(applyCouponRules('cupom TURBO99', 'Amazon').priceLost, false);
});

test('cupom sem regra pode ser removido ou ir para revisão', () => {
  const st = config.couponRules.stores.Amazon;
  st.unknown = 'review';
  assert.deepEqual(applyCouponRules('cupom: NOVIDADE7', 'Amazon').review, ['NOVIDADE7']);
  st.unknown = 'remove';
  assert.equal(applyCouponRules('cupom: NOVIDADE7', 'Amazon').text, '');
  st.unknown = 'keep';
});

test('mensagem vira o post no modelo, com o seu link e o seu cupom', async () => {
  const r = await processText({ text: msg('JOAO10') });
  assert.equal(r.action, 'queue');
  assert.equal(
    formatOffer(r.offer).replace(/ /g, ' '),
    [
      '🎇 *Fone Bluetooth XYZ*:',
      '',
      'De: R$ 200,00 ❌',
      '💸 *Por: R$ 120,00* 🔥',
      '',
      '🔗 Compre aqui: https://www.amazon.com.br/dp/B0ABCDEF12?tag=teste-20',
      '',
      '🎟 Use o cupom: MEU10',
      '',
      config.message.footer,
    ].join('\n'),
  );
});

test('sem cupom e sem preço antigo, as linhas somem', async () => {
  const r = await processText({ text: `Cabo USB\nR$ 15,00 no pix\n${LINK}` });
  const post = formatOffer(r.offer);
  assert.doesNotMatch(post, /cupom|De:/);
  assert.match(post, /no Pix/);
});

test('três preços diferentes: mantém o texto original', async () => {
  const r = await processText({ text: `Kit panelas\nR$ 100 R$ 150 R$ 200\n${LINK}` });
  assert.equal(r.offer.templated, false);
  assert.match(formatOffer(r.offer), /R\$ 100 R\$ 150 R\$ 200/);
});

test('filtro e loja não suportada', async () => {
  config.filters.blockWords = ['fone'];
  assert.equal((await processText({ text: msg() })).action, 'blocked');
  config.filters.blockWords = [];
  assert.equal((await processText({ text: 'Oferta R$ 10\nhttps://loja.exemplo.com/p' })).action, 'ignored');
});

test('modelo: bloco desligado e título cortado numa palavra', () => {
  assert.equal(renderTemplate('{{#cupom}}c {cupom}{{/cupom}}{link}', { cupom: 'X', link: 'l' }, { cupom: false }), 'l');
  assert.equal(shortTitle('Cafeteira elétrica programável inox', 20), 'Cafeteira elétrica');
  assert.equal(shortTitle('*🛍️ Tênis Corrida*'), 'Tênis Corrida');
});

test('editar o cupom troca o código no texto pronto', () => {
  assert.equal(setCouponInText('A\ncupom ABC10\nhttp://l', 'ABC10', 'XYZ20', 'http://l'), 'A\ncupom XYZ20\nhttp://l');
  assert.match(setCouponInText('A\nhttp://l', null, 'XYZ20', 'http://l'), /Use o cupom: XYZ20\n\nhttp:\/\/l/);
});

test('produto já postado pode voltar; com repeatHours, espera', async () => {
  const { markPosted } = await import('../src/db.js');
  const { offer } = await processText({ text: msg() });
  markPosted({ ...offer, id: 'x' }, 'ok');
  assert.equal((await processText({ text: msg() })).action, 'queue');
  config.clone.repeatHours = 24;
  assert.equal((await processText({ text: msg() })).action, 'ignored');
  config.clone.repeatHours = 0;
});

test('anúncio de desconto não vira preço de produto', async () => {
  const r = await processText({ text: `COFFEE ESPORTES\nR$150 OFF em compras acima de R$999\n${LINK}` });
  assert.equal(r.offer.price, null);
  assert.equal(r.offer.templated, false);
  assert.match(formatOffer(r.offer), /R\$150 OFF em compras acima de R\$999/);
  const real = await processText({ text: `Mouse\nR$ 20 de desconto\nPor R$ 80\n${LINK}` });
  assert.equal(real.offer.price, 80);
});

test('propaganda de outro perfil nunca sai no post', async () => {
  const ad = '💗 Oi, sigam nosso perfil do Instagram: @promoscjessi';
  // oferta normal, mensagem que mantém o texto original e oferta que já estava na fila
  for (const text of [`${msg('PUBLICO5')}\n\n${ad}`, `Kit panelas\nR$ 100 R$ 150 R$ 200\n${LINK}\n${ad}`]) {
    const r = await processText({ text });
    assert.doesNotMatch(r.offer.text, /promoscjessi|sigam/i);
    assert.doesNotMatch(formatOffer(r.offer), /promoscjessi|sigam/i);
  }
  assert.doesNotMatch(formatOffer({ clone: true, text: `Oferta\n${ad}` }), /promoscjessi/);
  // nome de produto com palavras parecidas continua
  const ok = await processText({ text: `Ring Light para Instagram e TikTok\nR$ 50\n${LINK}` });
  assert.match(formatOffer(ok.offer), /Ring Light para Instagram/);
});

// Avisos no formato dos que chegaram nos grupos em 30/12 (o link abria a vitrine de quem postou)
const VITRINE = 'https://www.mercadolivre.com.br/social/outrapessoa?matt_word=outra';
const AVISO = `CUPOM NO MERCADO LIVRE 🚨\n\n🎟️ Código: \`QUEROPROMOS20\`\n👉🏻 20% OFF em compras acima de R$ 79 limitado a R$ 60\n\n🔗 ${VITRINE}`;

test('aviso de cupom: lê o código e o benefício, e não confunde com oferta de produto', () => {
  assert.deepEqual(parseCouponNotice(AVISO), [{ code: 'QUEROPROMOS20', benefit: '20% OFF em compras acima de R$ 79 limitado a R$ 60' }]);
  assert.deepEqual(parseCouponNotice('NOVO CUPOM MELI\n*ABC30* não conta aqui\nUse o cupom: SEUFAVORITO30 → 30% OFF\nUse o cupom: POUPA35 → 35% OFF'), [
    { code: 'SEUFAVORITO30', benefit: '30% OFF' },
    { code: 'POUPA35', benefit: '35% OFF' },
  ]);
  assert.deepEqual(parseCouponNotice('🚨 CUPONS MERCADO LIVRE\n→ 10% OFF em compras > R$199 limitado a R$150 >\nCupom: VALE10X'), [{ code: 'VALE10X', benefit: '10% OFF em compras > R$199 limitado a R$150' }]);
  for (const produto of [
    `CUPOM ATIVO 🔥\nTênis Nike\nDe R$ 200 por R$ 99\ncupom: ABC10\n${VITRINE}`,
    `CUPOM ATIVO 🔥\nTênis Nike\n💰 *Por: R$ 99,90*\ncupom: ABC10`,
    'CUPOM ATIVO\nTênis Nike\n🔥 R$ 99,90 no pix\ncupom: ABC10',
    'Tênis Nike\nAcabamento novo\ncupom: ABC10',
    'CUPOM NO MERCADO LIVRE 🚨\nAtive aqui e pesquise pelo produto desejado:',
    'CUPOM RELAMPAGO\n10% OFF em tudo',
  ]) assert.equal(parseCouponNotice(produto), null, produto);
  assert.deepEqual(parseCouponNotice('cupom\nCódigo do produto: ABCD1234'), null);
});

test('aviso de cupom do Mercado Livre vira post com o seu link, na frente da fila', async () => {
  const { ml } = await import('../src/sources/mercadolivre.js');
  const before = ml.params;
  ml.params = [['matt_word', 'minha'], ['matt_tool', '123']];
  const r = await processText({ text: AVISO, jid: 'g1' });
  assert.equal(r.action, 'queue', r.reason);
  assert.match(r.offer.text, /Use o cupom: \*QUEROPROMOS20\*/);
  assert.match(r.offer.text, /20% OFF/);
  assert.match(r.offer.link, /^https:\/\/www\.mercadolivre\.com\.br\/ofertas\?matt_word=minha/);
  assert.ok(r.offer.text.includes(r.offer.link));
  assert.doesNotMatch(r.offer.text, /outrapessoa|matt_word=outra/);
  assert.ok(r.offer.pinnedAt && !r.offer.manual);
  // cupom de outro afiliado não sai
  assert.equal((await processText({ text: AVISO.replace('QUEROPROMOS20', 'TURBO99') })).action, 'ignored');
  ml.params = null;
  const semLink = await processText({ text: AVISO });
  assert.equal(semLink.offer.link, '');
  assert.doesNotMatch(semLink.offer.text, /https?:/);
  ml.params = before;
});
