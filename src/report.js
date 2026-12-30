// Relatório de desempenho a partir do histórico de posts.

const dayKey = (t) => new Date(t).toLocaleDateString('sv-SE'); // AAAA-MM-DD no fuso local

/**
 * { days, history, stats, groupNames } → números para a aba Relatório.
 * Só conta posts que saíram (result 'ok') dentro dos últimos `days` dias, incluindo hoje.
 */
export function buildReport({ days = 14, history = [], stats = {}, groupNames = {} }) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (days - 1));
  const labels = Array.from({ length: days }, (_, i) => {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    return dayKey(d);
  });

  // reprovadas por você não são falha de envio
  const inRange = history.filter((h) => h.postedAt >= start.getTime() && h.result !== 'rejeitado');
  const ok = inRange.filter((h) => h.result === 'ok');

  const perDay = Object.fromEntries(labels.map((d) => [d, { day: d, posts: 0, failed: 0, blocked: stats.blockedByDay?.[d] || 0 }]));
  for (const h of inRange) {
    const d = perDay[dayKey(h.postedAt)];
    if (d) h.result === 'ok' ? d.posts++ : d.failed++;
  }

  const byHour = Array(24).fill(0);
  for (const h of ok) byHour[new Date(h.postedAt).getHours()]++;

  const count = (fn) => {
    const m = {};
    for (const h of ok) {
      const k = fn(h);
      m[k] = (m[k] || 0) + 1;
    }
    return Object.entries(m)
      .map(([name, n]) => ({ name, n }))
      .sort((a, b) => b.n - a.n);
  };

  const source = (h) => {
    if (h.manual) return 'Adicionadas no painel';
    if (h.sourceGroup) return groupNames[h.sourceGroup] || 'Grupo (nome indisponível)';
    if (h.clone) return 'Grupos copiados (antes do relatório)';
    return h.store === 'Shopee' ? 'Shopee automática' : 'Outras';
  };
  const linkType = (h) => (h.store !== 'Mercado Livre' ? 'Outras lojas' : h.linkType === 'meli' ? 'Link oficial (meli.la)' : h.linkType === 'padrao' ? 'Link padrão' : 'Sem informação');

  const discounts = ok.map((h) => h.discount ?? h.discountPct).filter((d) => d > 0);
  const bestHour = byHour.indexOf(Math.max(...byHour));
  const activeDays = Object.values(perDay).filter((d) => d.posts > 0).length;

  return {
    days,
    totals: {
      posts: ok.length,
      failed: inRange.length - ok.length,
      blocked: Object.values(perDay).reduce((s, d) => s + d.blocked, 0),
      rejected: history.filter((h) => h.result === 'rejeitado' && h.postedAt >= start.getTime()).length,
      avgPerActiveDay: activeDays ? Math.round((ok.length / activeDays) * 10) / 10 : 0,
      withCoupon: ok.filter((h) => h.coupon).length,
      avgDiscount: discounts.length ? Math.round(discounts.reduce((a, b) => a + b, 0) / discounts.length) : null,
      bestHour: ok.length ? bestHour : null,
    },
    perDay: Object.values(perDay),
    byHour,
    byStore: count((h) => h.store || 'Outra'),
    bySource: count(source),
    byLinkType: count(linkType),
  };
}
