/**
 * 一籃子公司的營收預測回測：量「只用當時已知資料」預測下一季營收的誤差。
 * 用法：npm run backtest -- [--grid] [TICKER ...]
 */
import { Http } from '../src/core/http.js';
import { loadFundamentals } from '../src/core/sec.js';
import { DEFAULT_CONFIG, METHODS, backtestSeries, mean, median, type AdaptiveConfig } from '../src/core/forecast.js';

const DEFAULT_BASKET = [
  'NVDA', 'AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'CRM', 'NOW', 'CRWD', 'SNOW',
  'DDOG', 'PLTR', 'AMD', 'AVGO', 'MU', 'COST', 'NKE', 'SBUX', 'CAT', 'DE',
  'LLY', 'ISRG', 'NFLX', 'ADBE', 'ORCL', 'PANW', 'ZS', 'NET', 'TSLA', 'UBER',
  'ABNB', 'HD', 'WMT', 'MCD', 'V', 'MA', 'INTU', 'TXN', 'QCOM', 'LULU',
];

const args = process.argv.slice(2);
const grid = args.includes('--grid');
const tickers = args.filter((a) => !a.startsWith('--'));
const basket = tickers.length ? tickers : DEFAULT_BASKET;
const http = new Http('.cache/http');

const series: { ticker: string; revenue: number[] }[] = [];
for (const t of basket) {
  try {
    const f = await loadFundamentals(http, t);
    const revenue = f.quarters.map((q) => q.revenue).filter((v): v is number => v !== null && v > 0);
    if (revenue.length >= 14) series.push({ ticker: t, revenue });
    else console.log(`略過 ${t}：季度營收只有 ${revenue.length} 季`);
  } catch (err) {
    console.log(`略過 ${t}：${err instanceof Error ? err.message : String(err)}`);
  }
}

function run(cfg: AdaptiveConfig, verbose: boolean): { mdape: number; mape: number; within2: number; coverage: number; n: number } {
  const pooled: Record<string, number[]> = { adaptive: [] };
  for (const m of METHODS) pooled[m.id] = [];
  let covered = 0;
  let total = 0;
  for (const s of series) {
    const { summaries, details } = backtestSeries(s.revenue, 12, cfg);
    for (const d of details) {
      pooled.adaptive.push(Math.abs(d.errorPct));
      total++;
      if (d.actual >= d.low && d.actual <= d.high) covered++;
    }
    // 固定方法的逐季誤差：重跑一次取得明細
    const n = s.revenue.length;
    for (let t = Math.max(8, n - 12); t < n; t++) {
      for (const m of METHODS) {
        const p = m.predict(s.revenue.slice(0, t));
        if (p !== null && p > 0) pooled[m.id].push(Math.abs(p / s.revenue[t] - 1) * 100);
      }
    }
    if (verbose) {
      const a = summaries[0];
      const bestFixed = summaries.slice(1).filter((x) => x.n > 0).sort((x, y) => x.mdape - y.mdape)[0];
      console.log(
        `${s.ticker.padEnd(6)} adaptive 中位誤差 ${a.mdape.toFixed(2)}%  平均 ${a.mape.toFixed(2)}%  區間涵蓋 ${((a.coverage ?? 0) * 100).toFixed(0)}%  | 最佳固定法 ${bestFixed?.id} ${bestFixed?.mdape.toFixed(2)}%`,
      );
    }
  }
  if (verbose) {
    console.log('\n合併所有公司、所有季度：');
    for (const [id, e] of Object.entries(pooled)) {
      console.log(
        `${id.padEnd(14)} n=${String(e.length).padEnd(4)} 中位誤差 ${median(e).toFixed(2)}%  平均誤差 ${mean(e).toFixed(2)}%  誤差≤2% 的比例 ${((e.filter((x) => x <= 2).length / e.length) * 100).toFixed(0)}%`,
      );
    }
    console.log(`adaptive 的 80% 區間實際涵蓋率：${((covered / total) * 100).toFixed(0)}%（目標 80%）`);
  }
  const e = pooled.adaptive;
  return { mdape: median(e), mape: mean(e), within2: e.filter((x) => x <= 2).length / e.length, coverage: covered / total, n: e.length };
}

console.log(`公司數 ${series.length}`);
run(DEFAULT_CONFIG, true);

if (grid) {
  console.log('\n參數掃描（window, topK, biasShrink）：');
  for (const window of [6, 8, 12]) {
    for (const topK of [2, 3, 4, 99]) {
      for (const biasShrink of [0, 0.25]) {
        const r = run({ window, topK, biasShrink, minScored: 4 }, false);
        console.log(
          `w=${window} k=${topK} b=${biasShrink}  中位 ${r.mdape.toFixed(2)}%  平均 ${r.mape.toFixed(2)}%  ≤2%: ${(r.within2 * 100).toFixed(0)}%  涵蓋 ${(r.coverage * 100).toFixed(0)}%`,
        );
      }
    }
  }
}
