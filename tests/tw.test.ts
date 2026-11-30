import { describe, expect, it } from 'vitest';
import { daysUntil } from '../src/core/auto.js';
import { monthlyAnchor } from '../src/core/model.js';
import { fmtMoney, loc, money, useCurrency } from '../src/core/money.js';
import { buildTaiwanQuarters, parseMonthlyRevenue, parseTaiwanTicker, taiwanFilingDeadline } from '../src/core/tw.js';
import { caseKey, scaleByUnit } from '../src/core/workflow.js';
import { fakeQuarters } from './helpers.js';

const row = (date: string, type: string, value: number): Record<string, unknown> => ({ date, stock_id: '2330', type, value });

describe('台股代號', () => {
  it('應該認得純數字與帶 .TW／.TWO 的寫法，其他格式不當成台股', () => {
    expect(parseTaiwanTicker('2330')).toBe('2330');
    expect(parseTaiwanTicker(' 2454.tw ')).toBe('2454');
    expect(parseTaiwanTicker('6488.TWO')).toBe('6488');
    expect(parseTaiwanTicker('NVDA')).toBeNull();
    expect(parseTaiwanTicker('BRK-B')).toBeNull();
  });

  it('應該讓研究檔的鍵對台股用股票代號、對美股用正規化代號', () => {
    expect(caseKey('2330.TW')).toBe('2330');
    expect(caseKey('brk.b')).toBe('BRK-B');
  });

  it('應該照法定期限推出財報最晚公布日', () => {
    expect(taiwanFilingDeadline('2024-03-31')).toBe('2024-05-15');
    expect(taiwanFilingDeadline('2024-12-31')).toBe('2025-03-31');
  });
});

describe('台股財報整理', () => {
  const statements = [
    row('2025-03-31', 'Revenue', 800e8),
    row('2025-03-31', 'GrossProfit', 400e8),
    row('2025-03-31', 'OperatingIncome', 300e8),
    row('2025-03-31', 'EquityAttributableToOwnersOfParent', 250e8),
    row('2025-03-31', 'EPS', 10),
    row('2025-06-30', 'Revenue', 900e8),
    row('2025-06-30', 'PreTaxIncome', 330e8),
    row('2025-06-30', 'IncomeAfterTaxes', 270e8),
    row('2025-06-30', 'EPS', 10.8),
  ];
  const balance = [row('2025-06-30', 'CashAndCashEquivalents', 1000e8), row('2025-06-30', 'BondsPayable', 300e8), row('2025-06-30', 'OrdinaryShare', 250e8)];

  it('應該把長表轉成季度列，並由淨利除以每股盈餘反推股數', () => {
    const { quarters, sharesOutstanding } = buildTaiwanQuarters(statements, balance);
    expect(quarters.map((q) => q.label)).toEqual(['1Q25', '2Q25']);
    expect(quarters[0]).toMatchObject({ revenue: 800e8, opIncome: 300e8, epsDiluted: 10, sharesDiluted: 25e8, cash: null });
    expect(quarters[1]).toMatchObject({ cash: 1000e8, debt: 300e8, netIncome: 270e8 });
    expect(sharesOutstanding).toBe(25e8);
  });

  it('應該在沒有營業利益時改用稅前淨利並留下說明', () => {
    const { quarters, warnings } = buildTaiwanQuarters(statements, balance);
    expect(quarters[1].opIncome).toBe(330e8);
    expect(warnings.join('')).toContain('稅前淨利');
  });

  it('應該把月營收的年月整理成 YYYY-MM', () => {
    const m = parseMonthlyRevenue([{ date: '2026-02-01', revenue: 5, revenue_month: 1, revenue_year: 2026, create_time: '2026-02-10' }]);
    expect(m).toEqual([{ ym: '2026-01', revenue: 5, published: '2026-02-10' }]);
  });
});

describe('以月營收為錨', () => {
  const trend = { value: 320, low: 300, high: 340 };
  const monthly = (rows: [string, number][]): { ym: string; revenue: number; published: string }[] => rows.map(([ym, revenue]) => ({ ym, revenue, published: '' }));

  it('應該在三個月都公布時直接用合計', () => {
    const r = monthlyAnchor('2026-12', monthly([['2026-10', 100], ['2026-11', 110], ['2026-12', 120]]), trend);
    expect(r && 'range' in r ? r.range.value : null).toBe(330);
    expect(r && 'range' in r ? r.months : 0).toBe(3);
  });

  it('應該在只公布一個月時，用去年同月占全季的比例推到全季', () => {
    const r = monthlyAnchor('2026-12', monthly([['2025-10', 50], ['2025-11', 75], ['2025-12', 75], ['2026-10', 60]]), trend);
    const v = r && 'range' in r ? r.range : null;
    expect(v?.value).toBeCloseTo(60 / 0.25, 6);
    expect(v?.low).toBeLessThan(v?.value ?? 0);
    expect(v?.high).toBeGreaterThan(v?.value ?? 0);
  });

  it('應該在沒有那一季的月營收時回傳 null', () => {
    expect(monthlyAnchor('2026-12', monthly([['2026-06', 100]]), trend)).toBeNull();
    expect(monthlyAnchor('2026-12', undefined, trend)).toBeNull();
  });

  it('應該照過去的比例校準月營收合計與財報營收的小差距', () => {
    const hist = fakeQuarters(8);
    const rows: [string, number][] = [];
    for (const q of hist) {
      const each = ((q.revenue ?? 0) * 1.02) / 3;
      const m = Number(q.ym.slice(5, 7));
      const y = q.ym.slice(0, 4);
      for (const k of [m - 2, m - 1, m]) rows.push([`${y}-${String(k).padStart(2, '0')}`, each]);
    }
    rows.push(['2024-01', 102], ['2024-02', 102], ['2024-03', 102]);
    const r = monthlyAnchor('2024-03', monthly(rows), trend, hist);
    expect(r && 'range' in r ? r.range.value : null).toBeCloseTo(300, 6);
    expect(r && 'range' in r ? r.basis : '').toContain('校準');
  });

  it('應該在口徑對不上時（金融業）不使用月營收', () => {
    const hist = fakeQuarters(8);
    const rows: [string, number][] = [];
    for (const q of hist) {
      const m = Number(q.ym.slice(5, 7));
      for (const k of [m - 2, m - 1, m]) rows.push([`${q.ym.slice(0, 4)}-${String(k).padStart(2, '0')}`, (q.revenue ?? 0) / 9]);
    }
    rows.push(['2024-01', 1]);
    const r = monthlyAnchor('2024-03', monthly(rows), trend, hist);
    expect(r && 'skip' in r ? r.skip : '').toContain('口徑不一致');
  });
});

describe('幣別顯示', () => {
  it('應該讓台股用億元、美股用百萬美元，並把範本裡的說法換掉', () => {
    useCurrency('TWD');
    expect(fmtMoney(12_345e8)).toBe('12,345');
    expect(fmtMoney(5.25e8)).toBe('5.25');
    expect(loc('營收 100 百萬美元，每股 3 美元（GAAP）')).toBe('營收 100 億元，每股 3 元（IFRS）');
    expect(money().inputUnit).toBe('twd_100m');
    useCurrency('USD');
    expect(fmtMoney(1_234_000_000)).toBe('1,234');
    expect(loc('營收 100 百萬美元')).toBe('營收 100 百萬美元');
    useCurrency(undefined);
    expect(money().currency).toBe('USD');
  });

  it('應該認得新台幣的單位', () => {
    expect(scaleByUnit(12, 'twd_100m')).toBe(12e8);
    expect(scaleByUnit(3, 'TWD_billions')).toBe(3e9);
  });
});

describe('例行更新', () => {
  it('應該算出離財報還有幾天，過了就是負數，沒有日期回傳 null', () => {
    expect(daysUntil('2026-12-10', '2026-11-30')).toBe(10);
    expect(daysUntil('2026-11-20', '2026-11-30')).toBe(-10);
    expect(daysUntil(undefined)).toBeNull();
  });
});
