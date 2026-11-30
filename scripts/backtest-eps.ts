/**
 * 每股盈餘的準度比較：
 *  A. 機械模型（營收 × 利益率 − 營業利益以下 ÷ 股數），逐季只用當時已知的資料
 *  B. 分析師共識（公布前）
 *  C. 共識 ×（1＋這家公司其他幾季超出共識幅度的中位數）
 * 用法：npx tsx scripts/backtest-eps.ts [TICKER ...]
 */
import { Http } from '../src/core/http.js';
import { mean, median } from '../src/core/forecast.js';
import { getNasdaqConsensus } from '../src/core/market.js';
import { buildModel } from '../src/core/model.js';
import { loadFundamentals } from '../src/core/sec.js';

const BASKET = ['NVDA', 'AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'CRM', 'NOW', 'CRWD', 'SNOW', 'DDOG', 'PLTR', 'AMD', 'AVGO', 'MU', 'COST', 'NKE', 'SBUX', 'CAT', 'DE', 'LLY', 'ISRG', 'NFLX', 'ADBE', 'ORCL', 'PANW', 'ZS', 'NET', 'TSLA', 'UBER', 'ABNB', 'HD', 'WMT', 'MCD', 'V', 'MA', 'INTU', 'TXN', 'QCOM', 'LULU'];
const tickers = process.argv.slice(2).length ? process.argv.slice(2) : BASKET;
const http = new Http('.cache/http');

const gaapErr: number[] = [];
const marginErr: number[] = [];
const revErr: number[] = [];
const rawCons: number[] = [];
const adjCons: number[] = [];
const adjConsShrunk: number[] = [];
const causalRaw: number[] = [];
const causalAdj: number[] = [];
let beats = 0;
let total = 0;

for (const t of tickers) {
  try {
    const f = await loadFundamentals(http, t);
    const n = f.quarters.length;
    for (let k = Math.max(10, n - 8); k < n; k++) {
      const actual = f.quarters[k];
      const m = buildModel({ fundamentals: { ...f, quarters: f.quarters.slice(0, k), warnings: [] }, consensus: null, evidence: [], overrides: [] });
      const p = m.forecast[0];
      if (actual.revenue) revErr.push(Math.abs(p.revenue.value / actual.revenue - 1) * 100);
      if (actual.opIncome !== null && actual.revenue) marginErr.push(Math.abs(p.opMargin.value - actual.opIncome / actual.revenue) * 100);
      if (actual.epsDiluted !== null && Math.abs(actual.epsDiluted) >= 0.1) gaapErr.push(Math.abs(p.eps.value / actual.epsDiluted - 1) * 100);
    }
    const c = await getNasdaqConsensus(http, t);
    const s = c.surprises.filter((x) => x.consensus !== null && Math.abs(x.consensus) >= 0.1);
    for (let i = 0; i < s.length; i++) {
      const cons = s[i].consensus ?? 0;
      rawCons.push(Math.abs(cons / s[i].actual - 1) * 100);
      total++;
      if (s[i].actual > cons) beats++;
      const others = s.filter((_, j) => j !== i).map((x) => x.actual / (x.consensus ?? 1) - 1);
      const b = others.length >= 2 ? median(others) : 0;
      adjCons.push(Math.abs((cons * (1 + b)) / s[i].actual - 1) * 100);
      adjConsShrunk.push(Math.abs((cons * (1 + 0.5 * b)) / s[i].actual - 1) * 100);
      // 嚴格只用更早的季度（至少兩季）來估慣例，完全不偷看未來
      const prior = s.slice(0, i).map((x) => x.actual / (x.consensus ?? 1) - 1);
      if (prior.length >= 2) {
        causalRaw.push(Math.abs(cons / s[i].actual - 1) * 100);
        causalAdj.push(Math.abs((cons * (1 + median(prior))) / s[i].actual - 1) * 100);
      }
    }
  } catch (err) {
    console.log(`略過 ${t}：${err instanceof Error ? err.message : String(err)}`);
  }
}
const line = (name: string, e: number[]): void => console.log(`${name.padEnd(34)} n=${String(e.length).padEnd(4)} 中位誤差 ${median(e).toFixed(2)}%  平均 ${mean(e).toFixed(2)}%`);
console.log('— 機械模型（逐季樣本外，最近 8 季）—');
line('下一季營收', revErr);
console.log(`${'下一季營業利益率'.padEnd(34)} n=${String(marginErr.length).padEnd(4)} 中位誤差 ${median(marginErr).toFixed(2)} 個百分點  平均 ${mean(marginErr).toFixed(2)}`);
line('下一季 GAAP 每股盈餘', gaapErr);
console.log('— 分析師共識（最近 4 季，可比口徑）—');
line('B. 共識原值', rawCons);
line('C. 共識 ×（1＋其他季超出中位數）', adjCons);
line('C′. 只調一半', adjConsShrunk);
console.log('— 只用更早季度估慣例（嚴格樣本外）—');
line('B. 共識原值（同一批樣本）', causalRaw);
line('C. 共識 ×（1＋先前各季超出中位數）', causalAdj);
console.log(`實際高於共識的比例：${((beats / total) * 100).toFixed(0)}%（${beats}/${total}）`);
