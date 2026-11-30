/**
 * 台股回測：
 *  1. 公布 1、2、3 個月營收時，推出的季營收和財報季營收差多少
 *  2. 營收已知（3 個月都公布）之後，模型的營業利益率與每股盈餘還差多少
 * 用法：npx tsx scripts/backtest-tw.ts [代號 ...]
 */
import { mean, median, quantile } from '../src/core/forecast.js';
import { Http } from '../src/core/http.js';
import { buildModel, monthlyAnchor } from '../src/core/model.js';
import { shiftYm } from '../src/core/sec.js';
import { loadTaiwanFundamentals } from '../src/core/tw.js';

const BASKET = ['2330', '2317', '2454', '2308', '2382', '3711', '2412', '1301', '1303', '2002', '2603', '2912', '1216', '3008', '2357', '2379', '3034', '2303', '3231', '2345'];
const ids = process.argv.slice(2).length ? process.argv.slice(2) : BASKET;
const http = new Http('.cache/http');
const err: Record<number, number[]> = { 1: [], 2: [], 3: [] };
const trendErr: number[] = [];
const marginErr: number[] = [];
const epsErr: number[] = [];

for (const id of ids) {
  try {
    const f = await loadTaiwanFundamentals(http, id);
    const monthly = f.monthlyRevenue ?? [];
    const n = f.quarters.length;
    for (let k = Math.max(10, n - 8); k < n; k++) {
      const actual = f.quarters[k];
      if (!actual.revenue) continue;
      const hist = f.quarters.slice(0, k);
      const months = [shiftYm(actual.ym, -2), shiftYm(actual.ym, -1), actual.ym];
      const base = buildModel({ fundamentals: { ...f, quarters: hist, monthlyRevenue: [], warnings: [] }, consensus: null, evidence: [], overrides: [] });
      const trend = base.forecast[0].trendRevenue;
      trendErr.push(Math.abs(trend.value / actual.revenue - 1) * 100);
      for (const known of [1, 2, 3]) {
        const cutoff = months[known - 1];
        const asOf = monthly.filter((m) => m.ym <= cutoff);
        const a = monthlyAnchor(actual.ym, asOf, trend, hist);
        if (a && 'range' in a) err[known].push(Math.abs(a.range.value / actual.revenue - 1) * 100);
      }
      const m = buildModel({ fundamentals: { ...f, quarters: hist, monthlyRevenue: monthly.filter((x) => x.ym <= actual.ym), warnings: [] }, consensus: null, evidence: [], overrides: [] });
      const p = m.forecast[0];
      if (actual.opIncome !== null) marginErr.push(Math.abs(p.opMargin.value - actual.opIncome / actual.revenue) * 100);
      if (actual.epsDiluted !== null && Math.abs(actual.epsDiluted) >= 0.3) epsErr.push(Math.abs(p.eps.value / actual.epsDiluted - 1) * 100);
    }
  } catch (e) {
    console.log(`略過 ${id}：${e instanceof Error ? e.message : String(e)}`);
  }
}
const line = (name: string, e: number[], unit = '%'): void =>
  console.log(`${name.padEnd(30)} n=${String(e.length).padEnd(4)} 中位誤差 ${median(e).toFixed(2)}${unit}  平均 ${mean(e).toFixed(2)}${unit}  第 90 百分位 ${quantile(e, 0.9).toFixed(2)}${unit}`);
console.log(`台股 ${ids.length} 檔，每檔最近 8 季`);
line('季營收：只看歷史趨勢', trendErr);
line('季營收：已公布 1 個月', err[1]);
line('季營收：已公布 2 個月', err[2]);
line('季營收：已公布 3 個月', err[3]);
line('營業利益率（營收已知後）', marginErr, ' 個百分點');
line('每股盈餘（營收已知後）', epsErr);
