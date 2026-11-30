import { describe, expect, it } from 'vitest';
import { buildModel } from '../src/core/model.js';
import { newCase } from '../src/core/store.js';
import { firstStep, yearAgoLabel } from '../src/mcp/firstStep.js';
import { fakeFundamentals } from './helpers.js';

const base = (quarters = 12): Parameters<typeof firstStep>[0] => {
  const fundamentals = fakeFundamentals(quarters);
  return { caseFile: newCase('TEST', 'Test Corp', 'zh-TW'), fundamentals, model: buildModel({ fundamentals, consensus: null, evidence: [], overrides: [] }), nextEarnings: null };
};

describe('第一步給使用者看的內容', () => {
  it('應該照順序給出損益表、各部門、分析師提問、選題四段', () => {
    const t = firstStep(base()).text;
    const pos = ['## 1. 財務指標與簡明損益表', '## 2. 各部門的營收與獲利', '## 3. 上一季法說會，分析師問了什麼', '## 4. 你要研究哪一個問題？'].map((h) => t.indexOf(h));
    expect(pos.every((p) => p >= 0)).toBe(true);
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
  });

  it('應該在部門與法說提問還沒記錄時標示尚未備齊', () => {
    const r = firstStep(base());
    expect(r.missing).toEqual(['各部門的營收與營業利益', '上一季法說會分析師的提問']);
    expect(r.text).toContain('尚無資料：公司的部門別數字還沒有記錄');
    // 沒有分析師的主題時，不能假裝有選項 A
    expect(r.text).not.toContain('A. 沿用分析師');
    expect(r.text).toContain('請用你自己的話，說一個你注意到、覺得重要的問題');
  });

  it('應該列出各部門的營收、占比、年增與營業利益率', () => {
    const s = base();
    const last = s.fundamentals.quarters.at(-1)?.label ?? '';
    const prev = yearAgoLabel(last) ?? '';
    s.caseFile.segments = {
      names: ['雲端', '硬體'],
      values: { 雲端: { [last]: 600e6, [prev]: 400e6 }, 硬體: { [last]: 400e6, [prev]: 400e6 } },
      opIncome: { 雲端: { [last]: 240e6 } },
      keySegments: [],
      source: '公司 10-Q',
      date: '2026-10-22',
    };
    const r = firstStep(s);
    expect(r.missing).not.toContain('各部門的營收與營業利益');
    expect(r.text).toContain('| 雲端 | 600 | 60.0% | 50.0% | 240 | 40.0% |');
    expect(r.text).toContain('| 硬體 | 400 | 40.0% | 0.0% | 尚無資料 | 尚無資料 |');
  });

  it('應該把分析師的主題照次數排序，並拿前三名給使用者選', () => {
    const s = base();
    s.caseFile.qaTopics = [
      { topic: '毛利率', count: 2, examples: ['毛利率還會往上嗎'] },
      { topic: '算力部署', count: 7, examples: ['明年新增多少算力'] },
      { topic: '資本支出', count: 4, examples: [] },
      { topic: '匯率', count: 1, examples: [] },
    ];
    const r = firstStep(s);
    expect(r.topTopics).toEqual(['算力部署', '資本支出', '毛利率']);
    expect(r.text).toContain('1. 算力部署（7 次）：明年新增多少算力');
    expect(r.text).toContain('A. 沿用分析師問最多的主題：（1）算力部署、（2）資本支出、（3）毛利率，選一個。');
    expect(r.text).toContain('B. 你自己注意到、覺得重要的問題');
  });

  it('應該只給事實，不替使用者推薦題目', () => {
    const t = firstStep(base()).text;
    for (const word of ['建議', '值得', '優先研究', '看多', '看空']) expect(t).not.toContain(word);
  });

  it('應該在季度歷史不足時說明下一季是沿用值', () => {
    expect(firstStep(base(3)).text).toContain('只有 3 季，下一季的數字是沿用最近一季，不是推估');
  });
});
