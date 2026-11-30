import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Http, type FetchLike } from '../src/core/http.js';
import { adjustForSplits, buildQuarters, collectFlows, fiscalPosition, normalizeTicker, resolveCik, shiftQuarter, shiftYm, toQuarterly, type Flow } from '../src/core/sec.js';
import { fakeQuarters } from './helpers.js';

const flow = (start: string, end: string, val: number, filed = end): Flow => ({
  start,
  end,
  val,
  filed,
  days: Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000),
});

describe('財年位置', () => {
  it('應該把一月底結束的財年第一季（四月底）標成隔年的 1Q', () => {
    expect(fiscalPosition('2026-04-26', 1, 0)).toMatchObject({ fy: 2027, fq: 1, label: '1Q27', ym: '2026-04' });
  });

  it('應該把落在月初的季末歸到上個月（52／53 週制）', () => {
    expect(fiscalPosition('2023-07-01', 9, 0)).toMatchObject({ fq: 3, ym: '2023-06', fy: 2023 });
    expect(fiscalPosition('2023-01-01', 12, 0)).toMatchObject({ fq: 4, ym: '2022-12', fy: 2022 });
  });

  it('應該在財年結束月回傳第四季，並套用公司的財年標示差', () => {
    expect(fiscalPosition('2026-01-31', 1, -1)).toMatchObject({ fq: 4, fy: 2025, label: '4Q25' });
  });

  it('應該能往前往後推季別並跨年', () => {
    expect(shiftQuarter({ fy: 2026, fq: 4 }, 1)).toMatchObject({ fy: 2027, fq: 1, label: '1Q27' });
    expect(shiftQuarter({ fy: 2026, fq: 1 }, -4)).toMatchObject({ fy: 2025, fq: 1 });
    expect(shiftYm('2026-11', 3)).toBe('2027-02');
  });

  it('應該把代號正規化成大寫並把點換成連字號', () => {
    expect(normalizeTicker(' brk.b ')).toBe('BRK-B');
  });
});

describe('單季推算', () => {
  it('應該用「全年 − 前九個月」推出第四季', () => {
    const q = toQuarterly([
      flow('2025-01-01', '2025-03-31', 100),
      flow('2025-04-01', '2025-06-30', 110),
      flow('2025-01-01', '2025-06-30', 210),
      flow('2025-07-01', '2025-09-30', 120),
      flow('2025-01-01', '2025-09-30', 330),
      flow('2025-01-01', '2025-12-31', 480),
    ]);
    expect(q.map((x) => x.val)).toEqual([100, 110, 120, 150]);
    expect(q[3].derived).toBe(true);
    expect(q[0].derived).toBe(false);
  });

  it('應該用「上半年 − 第二季」往回推出第一季（剛上市的公司只申報這兩個數字）', () => {
    const q = toQuarterly([flow('2026-04-01', '2026-06-30', 7814), flow('2026-01-01', '2026-06-30', 12508), flow('2026-07-01', '2026-09-30', 14575), flow('2026-01-01', '2026-09-30', 27083)]);
    expect(q.map((x) => x.end)).toEqual(['2026-03-31', '2026-06-30', '2026-09-30']);
    expect(q.map((x) => x.val)).toEqual([4694, 7814, 14575]);
    expect(q[0].derived).toBe(true);
    expect(q[1].derived).toBe(false);
  });

  it('應該在只有累計數字時用相鄰累計相減得到單季', () => {
    const q = toQuarterly([flow('2025-01-01', '2025-03-31', 10), flow('2025-01-01', '2025-06-30', 25), flow('2025-01-01', '2025-09-30', 45), flow('2025-01-01', '2025-12-31', 70)]);
    expect(q.map((x) => x.val)).toEqual([10, 15, 20, 25]);
  });

  it('應該在沒有九個月累計時用「全年 − 三個單季」推出第四季', () => {
    const q = toQuarterly([flow('2025-01-01', '2025-03-31', 100), flow('2025-04-01', '2025-06-30', 110), flow('2025-07-01', '2025-09-30', 120), flow('2025-01-01', '2025-12-31', 480)]);
    expect(q.at(-1)?.val).toBe(150);
  });

  it('應該用天數加權反推加權平均股數的第四季', () => {
    const q = toQuarterly([flow('2025-01-01', '2025-09-30', 100), flow('2025-01-01', '2025-12-31', 101)], 'average');
    const q4 = q.at(-1)?.val ?? 0;
    expect(q4).toBeGreaterThan(103);
    expect(q4).toBeLessThan(105);
  });

  it('應該對同一期間保留最後申報的數字與第一次公開的日期', () => {
    const f = collectFlows([
      { start: '2025-01-01', end: '2025-03-31', val: 100, form: '10-Q', filed: '2025-05-01', fy: 2025, fp: 'Q1', accn: 'a' },
      { start: '2025-01-01', end: '2025-03-31', val: 98, form: '10-Q', filed: '2026-05-01', fy: 2026, fp: 'Q1', accn: 'b' },
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ val: 98, filed: '2025-05-01' });
  });
});

describe('拆股校正', () => {
  it('應該在股數跳十倍時把更早的股數與 EPS 調到拆股後基準', () => {
    const rows = fakeQuarters(8).map((r) => ({ ...r, derived: false }));
    for (let i = 0; i < 4; i++) {
      rows[i].sharesDiluted = 10e6;
      rows[i].epsDiluted = (rows[i].netIncome ?? 0) / 10e6;
    }
    const notes = adjustForSplits(rows);
    expect(notes.join('')).toContain('1 拆 10');
    expect(rows[0].sharesDiluted).toBeCloseTo(100e6, -3);
    expect(rows[0].epsDiluted).toBeCloseTo((rows[0].netIncome ?? 0) / 100e6, 6);
  });

  it('應該在股數正常變化時不做任何調整', () => {
    const rows = fakeQuarters(8).map((r, i) => ({ ...r, derived: false, sharesDiluted: 100e6 * (1 - i * 0.004) }));
    expect(adjustForSplits(rows)).toHaveLength(0);
  });
});

describe('從 SEC 事實建立季度表', () => {
  const fact = (start: string, end: string, val: number, form: string, fy: number, fp: string): Record<string, unknown> => ({ start, end, val, form, fy, fp, filed: end, accn: `${form}-${end}` });
  const facts = {
    facts: {
      'us-gaap': {
        Revenues: {
          units: {
            USD: [
              fact('2024-01-01', '2024-03-31', 100, '10-Q', 2024, 'Q1'),
              fact('2024-04-01', '2024-06-30', 110, '10-Q', 2024, 'Q2'),
              fact('2024-07-01', '2024-09-30', 120, '10-Q', 2024, 'Q3'),
              fact('2024-01-01', '2024-12-31', 470, '10-K', 2024, 'FY'),
              fact('2025-01-01', '2025-03-31', 130, '10-Q', 2025, 'Q1'),
            ],
          },
        },
        OperatingIncomeLoss: { units: { USD: [fact('2025-01-01', '2025-03-31', 26, '10-Q', 2025, 'Q1')] } },
      },
    },
  };

  it('應該排出連續五季並標出推算的第四季', () => {
    const { quarters, fiscalYearOffset } = buildQuarters(facts, 12);
    expect(quarters.map((q) => q.label)).toEqual(['1Q24', '2Q24', '3Q24', '4Q24', '1Q25']);
    expect(quarters[3]).toMatchObject({ revenue: 140, derived: true });
    expect(quarters[4].opIncome).toBe(26);
    expect(quarters[0].opIncome).toBeNull();
    expect(fiscalYearOffset).toBe(0);
  });

  it('應該在完全沒有營收資料時回報警告而不是丟錯', () => {
    const r = buildQuarters({ facts: { 'us-gaap': {} } }, 12);
    expect(r.quarters).toHaveLength(0);
    expect(r.warnings.join('')).toContain('找不到季度營收');
  });
});

describe('代號查詢', () => {
  /** 假的連線層：網址包含 key 就回對應內容；數字代表 HTTP 狀態碼 */
  const httpWith = async (routes: Record<string, unknown>): Promise<Http> => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'domain-alpha-cik-'));
    const fake: FetchLike = async (url) => {
      const hit = Object.entries(routes).find(([k]) => String(url).includes(k));
      if (!hit || typeof hit[1] === 'number') return { ok: false, status: typeof hit?.[1] === 'number' ? hit[1] : 404, text: async () => '' };
      return { ok: true, status: 200, text: async () => JSON.stringify(hit[1]) };
    };
    return new Http(dir, fake);
  };
  const entity = (cik: string, name: string, tickers?: string): unknown => ({ _id: cik, _source: { entity: `${name}${tickers ? ` (${tickers})` : ''}`, ...(tickers ? { tickers } : {}) } });

  it('應該用 SEC 的公司搜尋找到對照表沒有收錄的新上市代號', async () => {
    const http = await httpWith({
      'efts.sec.gov': { hits: { hits: [entity('1181412', 'SPACE EXPLORATION TECHNOLOGIES CORP', 'ZZNEW'), entity('2082524', 'Some Fund (Investment in ZzNew) L.P.')] } },
      'sec-cik-mapper': {},
    });
    expect(await resolveCik(http, 'zznew')).toBe('0001181412');
  });

  it('應該只接受代號完全相同的搜尋結果，其餘當成候選列在錯誤訊息裡', async () => {
    const http = await httpWith({
      'efts.sec.gov': { hits: { hits: [entity('1706431', 'Similar Holdings Inc', 'ZZNEA'), entity('2082524', 'Fund named ZZNEW L.P.')] } },
      'sec-cik-mapper': {},
    });
    await expect(resolveCik(http, 'ZZNEW')).rejects.toThrow(/找不到代號 ZZNEW.*ZZNEA（Similar Holdings Inc）/);
  });

  it('應該在公司搜尋連不上時退回對照表', async () => {
    const http = await httpWith({ 'efts.sec.gov': 503, 'sec-cik-mapper': { ZZOLD: '320193' } });
    expect(await resolveCik(http, 'ZZOLD')).toBe('0000320193');
  });
});
