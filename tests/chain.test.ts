import { describe, expect, it } from 'vitest';
import { evaluateChain, evaluateExpression, solveImplied, type ChainSpec } from '../src/core/chain.js';

const spec: ChainSpec = {
  output: 'revenue',
  steps: [
    { id: 'stores', label: '門市數', value: 100, low: 95, high: 105, source: '公司年報', kind: 'fact' },
    { id: 'sales', label: '單店營收', value: 2, low: 1.5, high: 3, kind: 'assumption' },
    { id: 'revenue', label: '營收', formula: 'stores * sales', unit: '百萬' },
  ],
};

describe('運算式', () => {
  it('應該照先乘除後加減與括號計算', () => {
    expect(evaluateExpression('1 + 2 * 3', {})).toBe(7);
    expect(evaluateExpression('(1 + 2) * 3', {})).toBe(9);
    expect(evaluateExpression('2 ^ 3 ^ 2', {})).toBe(512);
    expect(evaluateExpression('-a + 10', { a: 4 })).toBe(6);
  });

  it('應該把百分比寫法換成小數，並支援全形乘除號', () => {
    expect(evaluateExpression('200 * 30%', {})).toBeCloseTo(60, 10);
    expect(evaluateExpression('6 × 2 ÷ 4', {})).toBe(3);
  });

  it('應該支援 min、max、sum、avg', () => {
    expect(evaluateExpression('min(3, x) + max(1, 2) + sum(1,2,3) + avg(2,4)', { x: 5 })).toBe(14);
  });

  it('應該在用到未定義名稱或語法錯誤時說明原因', () => {
    expect(() => evaluateExpression('a * b', { a: 1 })).toThrow('沒有定義');
    expect(() => evaluateExpression('(1 + 2', {})).toThrow('右括號');
    expect(() => evaluateExpression('system(1)', {})).toThrow('不支援的函式');
  });
});

describe('算式鏈', () => {
  it('應該算出答案與上下緣', () => {
    const r = evaluateChain(spec);
    expect(r.ok).toBe(true);
    expect(r.output).toEqual({ value: 200, low: 95 * 1.5, high: 105 * 3 });
  });

  it('應該指出影響最大的那一步是最弱的一步，並說明它是假設', () => {
    const r = evaluateChain(spec);
    expect(r.weakest?.id).toBe('sales');
    expect(r.weakest?.reason).toContain('假設');
    expect(r.sensitivity[0].sharePct).toBeGreaterThan(80);
  });

  it('應該和對得上的獨立來源取交集把區間壓窄', () => {
    const r = evaluateChain({ ...spec, crossChecks: [{ label: '同業換算', low: 180, high: 240, source: '同業年報' }] });
    expect(r.crossChecks[0].overlaps).toBe(true);
    expect(r.narrowed).toMatchObject({ low: 180, high: 240 });
  });

  it('應該標出對不上的獨立來源，而且不拿它來壓區間', () => {
    const r = evaluateChain({ ...spec, crossChecks: [{ label: '離譜的來源', low: 900, high: 1000, source: '傳言' }] });
    expect(r.crossChecks[0].overlaps).toBe(false);
    expect(r.narrowed).toBeNull();
  });

  it('應該排除邏輯上不可能的數字', () => {
    const r = evaluateChain({
      output: 'share',
      steps: [{ id: 'share', label: '市占率', value: 0.9, low: 0.7, high: 1.3, hardMax: 1 }],
    });
    expect(r.output?.high).toBe(1);
    expect(r.excluded.join('')).toContain('市占率');
  });

  it('應該在有數字沒填時列出缺哪些，而不是用 0 代替', () => {
    const r = evaluateChain({ output: 'x', steps: [{ id: 'a', label: '還不知道的數字' }, { id: 'x', label: '答案', formula: 'a * 2' }] });
    expect(r.ok).toBe(false);
    expect(r.missing).toEqual(['還不知道的數字']);
  });

  it('應該擋下循環引用與重複代號', () => {
    const loop = evaluateChain({ output: 'a', steps: [{ id: 'a', label: 'A', formula: 'b + 1' }, { id: 'b', label: 'B', formula: 'a + 1' }] });
    expect(loop.ok).toBe(false);
    expect(loop.errors.join('')).toContain('循環');
    const dup = evaluateChain({ output: 'a', steps: [{ id: 'a', label: 'A', value: 1 }, { id: 'a', label: 'A2', value: 2 }] });
    expect(dup.errors.join('')).toContain('重複');
  });
});

describe('反推隱含值', () => {
  it('應該算出要讓答案等於目標時某一步得是多少', () => {
    expect(solveImplied(spec, 'sales', 250)).toBeCloseTo(2.5, 6);
    expect(solveImplied(spec, 'stores', 150)).toBeCloseTo(75, 6);
  });

  it('應該在對象不是輸入步驟時回傳 null', () => {
    expect(solveImplied(spec, 'revenue', 250)).toBeNull();
    expect(solveImplied(spec, 'nope', 250)).toBeNull();
  });
});
