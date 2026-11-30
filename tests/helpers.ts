import type { ConsensusData, Fundamentals, PriceHistory, QuarterRow } from '../src/core/types.js';
import { fiscalPosition } from '../src/core/sec.js';

/** 造一家假公司：季節性明顯、每年成長 10%，財年 12 月結束 */
export function fakeQuarters(count = 20, opts: { growth?: number; margin?: number } = {}): QuarterRow[] {
  const growth = opts.growth ?? 0.1;
  const margin = opts.margin ?? 0.2;
  const season = [0.9, 1.0, 1.05, 1.25];
  const rows: QuarterRow[] = [];
  let year = 2022;
  let q = 0;
  for (let i = 0; i < count; i++) {
    const month = (q + 1) * 3;
    const end = `${year}-${String(month).padStart(2, '0')}-${month === 6 || month === 9 ? '30' : '31'}`;
    const pos = fiscalPosition(end, 12, 0);
    const revenue = 1000e6 * season[q] * Math.pow(1 + growth, i / 4);
    const opIncome = revenue * margin;
    const netIncome = opIncome * 0.8;
    const shares = 100e6;
    rows.push({
      end,
      ym: pos.ym,
      fy: pos.fy,
      fq: pos.fq,
      label: pos.label,
      filed: new Date(Date.parse(end) + 30 * 86_400_000).toISOString().slice(0, 10),
      derived: q === 3,
      revenue,
      grossProfit: revenue * 0.5,
      opIncome,
      netIncome,
      epsDiluted: netIncome / shares,
      sharesDiluted: shares,
      sbc: revenue * 0.03,
      amortIntangibles: null,
      rnd: revenue * 0.1,
      sga: revenue * 0.2,
      cash: 500e6,
      debt: 200e6,
    });
    q += 1;
    if (q === 4) {
      q = 0;
      year += 1;
    }
  }
  return rows;
}

export function fakeFundamentals(count = 20): Fundamentals {
  return {
    profile: {
      ticker: 'TEST',
      cik: '0000000001',
      name: 'Test Corp',
      sic: '7372',
      sicDescription: 'Prepackaged Software',
      fiscalYearEndMonth: 12,
      fiscalYearOffset: 0,
      exchanges: ['Nasdaq'],
      currency: 'USD',
      market: 'US',
      priceSymbol: 'TEST',
    },
    quarters: fakeQuarters(count),
    sharesOutstanding: 100e6,
    filings: [],
    warnings: [],
  };
}

export function emptyConsensus(): ConsensusData {
  return { source: 'test', fetchedAt: '2026-01-01', quarterlyEps: [], yearlyEps: [], surprises: [], quarterlyRevenue: [], yearlyRevenue: [] };
}

/** 每個交易日 +0.1 的假股價 */
export function fakePrices(start: string, days: number, first = 100): PriceHistory {
  const points = [];
  let t = Date.parse(start);
  let p = first;
  while (points.length < days) {
    const d = new Date(t);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) {
      points.push({ date: d.toISOString().slice(0, 10), close: p });
      p += 0.1;
    }
    t += 86_400_000;
  }
  return { ticker: 'TEST', currency: 'USD', last: points.at(-1)?.close ?? null, points };
}
