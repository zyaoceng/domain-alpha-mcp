import { describe, expect, it } from 'vitest';
import { METHODS, adaptivePath, adaptivePredict, backtestSeries, guidanceAnchored, leastSquares, median, quantile } from '../src/core/forecast.js';
import { fakeQuarters } from './helpers.js';

const seasonal = fakeQuarters(24).map((q) => q.revenue ?? 0);
const method = (id: string): ((h: number[]) => number | null) => METHODS.find((m) => m.id === id)?.predict ?? (() => null);

describe('統計小工具', () => {
  it('應該算出中位數與線性內插的分位數', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(quantile([0, 10], 0.25)).toBe(2.5);
  });

  it('應該用最小平方解出直線的截距與斜率', () => {
    const beta = leastSquares([[1, 0], [1, 1], [1, 2]], [1, 3, 5]);
    expect(beta?.[0]).toBeCloseTo(1, 8);
    expect(beta?.[1]).toBeCloseTo(2, 8);
  });
});

describe('預測方法', () => {
  it('應該在固定年增率的季節性序列上，用「去年同季 × 年增率」精準命中下一季', () => {
    const actual = seasonal[23];
    const pred = method('yoy_last')(seasonal.slice(0, 23)) ?? 0;
    expect(Math.abs(pred / actual - 1)).toBeLessThan(0.001);
  });

  it('應該讓「最近 4 季季增率平均」在季節性序列上明顯比較不準', () => {
    const actual = seasonal[23];
    const naive = method('qoq4')(seasonal.slice(0, 23)) ?? 0;
    expect(Math.abs(naive / actual - 1)).toBeGreaterThan(0.05);
  });

  it('應該在歷史太短或有非正數時回傳 null 而不是亂算', () => {
    expect(method('yoy_last')([1, 2, 3])).toBeNull();
    expect(method('qoq4')([5, 4, 0, 2, 1])).toBeNull();
  });
});

describe('自動選方法', () => {
  it('應該在季節性序列上預測準確，且實際值落在區間內', () => {
    const p = adaptivePredict(seasonal.slice(0, 23));
    expect(p).not.toBeNull();
    const actual = seasonal[23];
    expect(Math.abs((p?.value ?? 0) / actual - 1)).toBeLessThan(0.01);
    expect(actual).toBeGreaterThanOrEqual(p?.low ?? Infinity);
    expect(actual).toBeLessThanOrEqual(p?.high ?? -Infinity);
    expect(p?.historicalMdape).toBeLessThan(1);
  });

  it('應該在歷史只有 6 季時退回簡單方法而不是放棄', () => {
    const p = adaptivePredict(seasonal.slice(0, 6));
    expect(p).not.toBeNull();
    expect(p?.value).toBeGreaterThan(0);
  });

  it('應該讓越遠的預測區間越寬', () => {
    const path = adaptivePath(seasonal.slice(0, 20).map((v, i) => v * (1 + ((i * 7) % 5) / 100)), 4);
    expect(path).toHaveLength(4);
    const width = (i: number): number => (path[i].high - path[i].low) / path[i].value;
    expect(width(3)).toBeGreaterThan(width(0));
  });

  it('應該在回測裡贏過「最近 4 季季增率平均」', () => {
    const noisy = seasonal.map((v, i) => v * (1 + (((i * 37) % 11) - 5) / 400));
    const { summaries } = backtestSeries(noisy, 12);
    const adaptive = summaries.find((s) => s.id === 'adaptive');
    const qoq4 = summaries.find((s) => s.id === 'qoq4');
    expect(adaptive?.n).toBe(12);
    expect(adaptive?.mdape ?? 99).toBeLessThan(qoq4?.mdape ?? 0);
  });
});

describe('以公司財測為錨', () => {
  it('應該在有過去超出幅度時用中位數調整財測中值', () => {
    const g = guidanceAnchored(100, 104, [1, 2, 3]);
    expect(g.value).toBeCloseTo(102 * 1.02, 6);
    expect(g.low).toBeCloseTo(102 * 1.01, 6);
    expect(g.hasHistory).toBe(true);
  });

  it('應該在沒有紀錄時取財測上緣並標成假設', () => {
    const g = guidanceAnchored(100, 104, []);
    expect(g.value).toBe(104);
    expect(g.hasHistory).toBe(false);
    expect(g.basis).toContain('假設');
  });
});
