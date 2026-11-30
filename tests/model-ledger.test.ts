import { describe, expect, it } from 'vitest';
import { lockPrediction, reconcileEntry, summarizeLedger, type Ledger, type LockInput } from '../src/core/ledger.js';
import { buildModel, forecastMargins } from '../src/core/model.js';
import type { Evidence } from '../src/core/types.js';
import { buildValuationHistory, runScenarios, suggestScenarios } from '../src/core/valuation.js';
import { applyRecordedActuals, normalizePeriod, scaleByUnit } from '../src/core/workflow.js';
import { emptyConsensus, fakeFundamentals, fakePrices } from './helpers.js';

const ev = (over: Partial<Evidence>): Evidence => ({ id: 'e1', metric: 'revenue', sourceType: 'company', sourceName: '財報新聞稿', date: '2027-01-30', kind: 'fact', ...over });

describe('模型', () => {
  it('應該推估到下一個完整財年結束，至少四季', () => {
    const m = buildModel({ fundamentals: fakeFundamentals(20), consensus: null, evidence: [], overrides: [] });
    expect(m.forecast.map((q) => q.label)).toEqual(['1Q27', '2Q27', '3Q27', '4Q27']);
    const m2 = buildModel({ fundamentals: fakeFundamentals(18), consensus: null, evidence: [], overrides: [] });
    expect(m2.forecast.map((q) => q.label)).toEqual(['3Q26', '4Q26', '1Q27', '2Q27', '3Q27', '4Q27']);
    expect(m2.years.find((y) => y.label === 'FY26')?.actualQuarters).toBe(2);
  });

  it('應該在季節性公司上讓下一季營收接近真實趨勢，EPS 等於淨利除以股數', () => {
    const f = fakeFundamentals(20);
    const m = buildModel({ fundamentals: f, consensus: null, evidence: [], overrides: [] });
    const next = m.forecast[0];
    const expected = 1000e6 * 0.9 * Math.pow(1.1, 5);
    expect(Math.abs(next.revenue.value / expected - 1)).toBeLessThan(0.01);
    expect(next.opMargin.value).toBeCloseTo(0.2, 2);
    expect(next.eps.value).toBeCloseTo(next.netIncome / next.shares, 10);
    expect(next.eps.low).toBeLessThanOrEqual(next.eps.value);
  });

  it('應該在沒有手動看法時以公司財測為錨', () => {
    const m = buildModel({
      fundamentals: fakeFundamentals(20),
      consensus: null,
      evidence: [ev({ period: '1Q27', low: 1500e6, high: 1540e6 }), ev({ id: 'b1', metric: 'guidance_beat_pct', value: 1 }), ev({ id: 'b2', metric: 'guidance_beat_pct', value: 3 })],
      overrides: [],
    });
    expect(m.forecast[0].revenue.value).toBeCloseTo(1520e6 * 1.02, -3);
    expect(m.forecast[0].revenueBasis).toContain('財測');
  });

  it('應該讓使用者給的數字優先於財測與基準', () => {
    const m = buildModel({
      fundamentals: fakeFundamentals(20),
      consensus: null,
      evidence: [ev({ period: '1Q27', low: 1500e6, high: 1540e6 })],
      overrides: [{ key: 'revenue', period: '1Q27', value: 1700e6, low: 1650e6, high: 1750e6, basis: '我的觀察', setAt: '2027-01-01' }],
    });
    expect(m.forecast[0].revenue).toEqual({ value: 1700e6, low: 1650e6, high: 1750e6 });
    const cmp = m.comparisons.find((c) => c.period === '1Q27' && c.otherName === '公司財測中值');
    expect(cmp?.flagged).toBe(true);
    expect(m.assumptions.find((a) => a.key === 'revenue' && a.period === '1Q27')?.overridden).toBe(true);
  });

  it('應該用公布的調整後 EPS 推出每股差額，並和共識比較', () => {
    const f = fakeFundamentals(20);
    const c = emptyConsensus();
    for (const q of f.quarters.slice(-4)) c.surprises.push({ ym: q.ym, dateReported: q.filed, actual: (q.epsDiluted ?? 0) + 0.5, consensus: null, surprisePct: null });
    c.quarterlyEps.push({ ym: '2027-03', mean: 1, high: null, low: null, analysts: 5, revisionsUp: null, revisionsDown: null });
    const m = buildModel({ fundamentals: f, consensus: c, evidence: [], overrides: [] });
    expect(m.forecast[0].adjBridge).toBeCloseTo(0.5, 6);
    expect(m.forecast[0].adjEps?.value).toBeCloseTo(m.forecast[0].eps.value + 0.5, 6);
    expect(m.comparisons.some((x) => x.metric === 'eps' && x.period === '1Q27')).toBe(true);
  });

  it('應該在完全沒有季度營收時說明無法建模', () => {
    expect(() => buildModel({ fundamentals: fakeFundamentals(0), consensus: null, evidence: [], overrides: [] })).toThrow('沒有可用的季度營收');
  });

  it('應該在利益率有季節性時選用去年同季法', () => {
    const m = Array.from({ length: 16 }, (_, i) => [0.1, 0.2, 0.3, 0.4][i % 4]);
    const r = forecastMargins(m, 2);
    expect(r.values[0]).toBeCloseTo(0.1, 6);
    expect(r.basis).toContain('去年同季');
  });
});

describe('以市場預期為錨', () => {
  const withMarket = (consEps: number): { f: ReturnType<typeof fakeFundamentals>; c: ReturnType<typeof emptyConsensus> } => {
    const f = fakeFundamentals(20);
    const c = emptyConsensus();
    // 過去四季：調整後 EPS 比 GAAP 多 0.5，實際比共識高 5%
    for (const q of f.quarters.slice(-4)) {
      const actual = (q.epsDiluted ?? 0) + 0.5;
      c.surprises.push({ ym: q.ym, dateReported: q.filed, actual, consensus: actual / 1.05, surprisePct: 5 });
    }
    c.quarterlyEps.push({ ym: '2027-03', mean: consEps, high: null, low: null, analysts: 8, revisionsUp: null, revisionsDown: null });
    return { f, c };
  };

  it('應該在沒有使用者看法時，讓每股盈餘等於共識乘上慣例超出幅度', () => {
    const { f, c } = withMarket(2.8);
    const m = buildModel({ fundamentals: f, consensus: c, evidence: [], overrides: [] });
    const q = m.forecast[0];
    expect(q.anchorEps?.value).toBeCloseTo(2.8 * 1.05, 6);
    expect(q.marginSource).toBe('implied');
    expect(q.adjEps?.value).toBeCloseTo(2.8 * 1.05, 6);
    expect(q.hasUserView).toBe(false);
    expect(q.userDelta.epsPct).toBeCloseTo(0, 6);
    expect(m.accuracy.typicalBeatPct).toBeCloseTo(5, 6);
    expect(q.adjEps?.low).toBeLessThan(q.adjEps?.value ?? 0);
  });

  it('應該讓使用者改利益率之後出現偏離，而且方向正確', () => {
    const { f, c } = withMarket(2.8);
    const base = buildModel({ fundamentals: f, consensus: c, evidence: [], overrides: [] }).forecast[0];
    const m = buildModel({
      fundamentals: f,
      consensus: c,
      evidence: [],
      overrides: [{ key: 'op_margin', period: '1Q27', value: base.opMargin.value + 0.02, basis: '成本下降', setAt: '2027-01-01' }],
    });
    const q = m.forecast[0];
    expect(q.marginSource).toBe('user');
    expect(q.hasUserView).toBe(true);
    expect(q.userDelta.epsPct).toBeGreaterThan(0);
    expect(q.adjEps?.value).toBeGreaterThan(base.adjEps?.value ?? Infinity);
    expect(q.userDelta.revenuePct).toBeCloseTo(0, 6);
  });

  it('應該在有賣方營收共識時用它當營收的錨，並保留趨勢推估當對照', () => {
    const { f, c } = withMarket(2.8);
    c.quarterlyRevenue.push({ ym: '2027-03', mean: 1500e6, high: null, low: null, analysts: 10, source: '測試來源' });
    const q = buildModel({ fundamentals: f, consensus: c, evidence: [], overrides: [] }).forecast[0];
    expect(q.revenueSource).toBe('consensus');
    expect(q.revenue.value).toBe(1500e6);
    expect(q.trendRevenue.value).not.toBe(1500e6);
    expect(q.revenue.low).toBeLessThan(1500e6);
  });

  it('應該在共識換算出的利益率不合理時改用趨勢並留下說明', () => {
    const { f, c } = withMarket(9);
    const m = buildModel({ fundamentals: f, consensus: c, evidence: [], overrides: [] });
    expect(m.forecast[0].marginSource).toBe('trend');
    expect(m.notes.join('')).toContain('差太多');
  });

  it('應該從記錄過的財測與之後的實際營收算出超出幅度', () => {
    const f = fakeFundamentals(20);
    const actual = f.quarters.at(-1)?.revenue ?? 0;
    const m = buildModel({ fundamentals: f, consensus: null, evidence: [ev({ period: '4Q26', low: actual / 1.04, high: actual / 1.02 })], overrides: [] });
    expect(m.guidanceBeatsPct).toHaveLength(1);
    expect(m.guidanceBeatsPct[0]).toBeGreaterThan(2);
    expect(m.guidanceBeatsPct[0]).toBeLessThan(4);
  });
});

describe('剛上市、季度歷史不足的公司', () => {
  it('應該在只有 3 季時照樣建出模型，營收沿用最近一季並標示歷史不足', () => {
    const f = fakeFundamentals(3);
    const m = buildModel({ fundamentals: f, consensus: null, evidence: [], overrides: [] });
    const q = m.forecast[0];
    expect(m.limitedHistory).toBe(true);
    expect(q.revenue.value).toBeCloseTo(f.quarters[2].revenue ?? 0, 0);
    expect(q.revenueBasis).toContain('沿用上一季');
    expect(q.opMargin.value).toBeCloseTo(0.2, 6);
    expect(Number.isFinite(q.eps.value)).toBe(true);
    expect(m.notes.join('')).toContain('只有 3 季');
    // 歷史不足時不外推：往後每一季都沿用最近一季，區間至少 15%
    const last = f.quarters[2].revenue ?? 0;
    expect(m.forecast.every((x) => Math.abs(x.revenue.value - last) < 1)).toBe(true);
    expect(q.revenue.low).toBeLessThanOrEqual(last * Math.exp(-0.15) + 1);
  });

  it('應該讓每股盈餘等於共識，不拿兩季的超出幅度去調整', () => {
    const f = fakeFundamentals(3);
    const c = emptyConsensus();
    // 上市後只公布過兩季，兩季都大幅超出共識
    for (const q of f.quarters.slice(-2)) {
      const actual = (q.epsDiluted ?? 0) + 0.5;
      c.surprises.push({ ym: q.ym, dateReported: q.filed, actual, consensus: actual / 1.9, surprisePct: 90 });
    }
    c.quarterlyEps.push({ ym: '2022-12', mean: 3.1, high: null, low: null, analysts: 10, revisionsUp: null, revisionsDown: null });
    const m = buildModel({ fundamentals: f, consensus: c, evidence: [], overrides: [] });
    const q = m.forecast[0];
    expect(m.accuracy.typicalBeatPct).toBeNull();
    expect(q.anchorEps?.value).toBeCloseTo(3.1, 6);
    expect(q.marginSource).toBe('implied');
    expect(q.adjEps?.value).toBeCloseTo(3.1, 6);
  });

  it('應該在季數足夠時不標示歷史不足', () => {
    const m = buildModel({ fundamentals: fakeFundamentals(20), consensus: null, evidence: [], overrides: [] });
    expect(m.limitedHistory).toBe(false);
  });
});

describe('輸入正規化', () => {
  it('應該把各種季別寫法統一', () => {
    expect(normalizePeriod('Q4 FY26')).toBe('4Q26');
    expect(normalizePeriod('4q2026')).toBe('4Q26');
    expect(normalizePeriod('fy2027')).toBe('FY27');
    expect(normalizePeriod('FY26 Q2')).toBe('2Q26');
  });

  it('應該只換算金額單位，比率不動', () => {
    expect(scaleByUnit(1.5, 'usd_billions')).toBe(1.5e9);
    expect(scaleByUnit(250, 'USD_millions')).toBe(250e6);
    expect(scaleByUnit(0.3, 'ratio')).toBe(0.3);
    expect(scaleByUnit(undefined, 'usd')).toBeUndefined();
  });

  it('應該把記錄的實際值接成新的一季，沒有記錄就不動', () => {
    const f = fakeFundamentals(20);
    expect(applyRecordedActuals(f, [])).toHaveLength(0);
    const notes = applyRecordedActuals(f, [ev({ metric: 'actual_revenue', period: '1Q27', value: 1500e6 }), ev({ id: 'e2', metric: 'actual_net_income', period: '1Q27', value: 240e6 })]);
    expect(notes).toHaveLength(1);
    expect(f.quarters.at(-1)).toMatchObject({ label: '1Q27', revenue: 1500e6, opIncome: null, epsDiluted: 2.4 });
  });
});

describe('估值', () => {
  it('應該只用當天已公布的財報算歷史倍數，並給出建議情境', () => {
    const f = fakeFundamentals(20);
    const h = buildValuationHistory(f, fakePrices('2023-01-02', 900), '2023-01-01');
    expect(h.evSales).not.toBeNull();
    expect(h.points.length).toBeGreaterThan(100);
    const s = suggestScenarios(h, 'ev_sales');
    expect(s?.setBy).toBe('suggested');
    expect(s?.bear.multiple).toBeLessThanOrEqual(s?.base.multiple ?? 0);
  });

  it('應該算出各情境股價，機率不是 100% 時按比例調整', () => {
    const f = fakeFundamentals(20);
    const h = buildValuationHistory(f, fakePrices('2023-01-02', 900), '2023-01-01');
    const m = buildModel({ fundamentals: f, consensus: null, evidence: [], overrides: [] });
    const r = runScenarios({ method: 'ev_sales', bear: { multiple: 1, probability: 0.5 }, base: { multiple: 2, probability: 0.5 }, bull: { multiple: 3, probability: 1 }, setBy: 'user', setAt: '2027-01-01' }, m, h);
    const fy = m.years.at(-1);
    expect(r.rows[1].impliedPrice).toBeCloseTo((2 * (fy?.revenue ?? 0) - (200e6 - 500e6)) / 100e6, 4);
    expect(r.rows.reduce((s, x) => s + x.probability, 0)).toBeCloseTo(1, 10);
    expect(r.notes.join('')).toContain('按比例');
  });
});

describe('預期差帳本', () => {
  const input = (over: Partial<LockInput> = {}): LockInput => ({
    ticker: 'TEST',
    period: '4Q26',
    ym: '2026-12',
    confidence: 70,
    revenue: { mine: 1700e6, market: 1650e6, guidance: null },
    opIncome: { mine: 340e6, market: null, guidance: null },
    eps: { mine: 2.8, market: 2.6, guidance: null },
    epsBasis: 'gaap',
    marketSource: '測試',
    ...over,
  });

  it('應該在對帳前允許修改預測並留下舊版本', () => {
    const ledger: Ledger = { version: 1, entries: [] };
    lockPrediction(ledger, input());
    const second = lockPrediction(ledger, input({ eps: { mine: 3, market: 2.6, guidance: null } }));
    expect(second.replaced).toBe(true);
    expect(ledger.entries).toHaveLength(1);
    expect(ledger.entries[0].revisions[0].eps).toBe(2.8);
  });

  it('應該在財報後填入實際值與股價報酬，之後不准再改預測', () => {
    const ledger: Ledger = { version: 1, entries: [] };
    const { entry } = lockPrediction(ledger, input());
    const f = fakeFundamentals(20);
    const q = f.quarters.at(-1);
    const out = reconcileEntry(entry, f, emptyConsensus(), fakePrices('2026-10-01', 200), new Date('2027-06-01'));
    expect(out.status).toBe('reconciled');
    expect(entry.revenue.actual).toBe(q?.revenue);
    expect(entry.eps.actual).toBeCloseTo(q?.epsDiluted ?? 0, 10);
    expect(entry.returns?.d5).toBeGreaterThan(entry.returns?.d1 ?? Infinity);
    expect(() => lockPrediction(ledger, input())).toThrow('不能再改');
  });

  it('應該在財報還沒出來時不對帳', () => {
    const ledger: Ledger = { version: 1, entries: [] };
    const { entry } = lockPrediction(ledger, input({ period: '1Q27', ym: '2027-03' }));
    expect(reconcileEntry(entry, fakeFundamentals(20), emptyConsensus(), fakePrices('2026-10-01', 50)).status).toBe('not_reported');
  });

  it('應該統計誰比較準，並在不到 12 次時說樣本不足', () => {
    const ledger: Ledger = { version: 1, entries: [] };
    const { entry } = lockPrediction(ledger, input());
    reconcileEntry(entry, fakeFundamentals(20), emptyConsensus(), fakePrices('2026-10-01', 200), new Date('2027-06-01'));
    const s = summarizeLedger(ledger);
    expect(s.reconciled).toBe(1);
    expect(s.enoughSamples).toBe(false);
    expect(s.message).toContain('樣本不足');
    expect(s.scores.find((x) => x.metric === 'revenue')?.n).toBe(1);
  });
});
