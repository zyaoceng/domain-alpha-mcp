/** 檢查台股資料：季營收、每股盈餘，以及「三個月營收合計 ÷ 財報季營收」。用法：npx tsx scripts/tw-probe.ts 2330 2882 */
import { Http } from '../src/core/http.js';
import { shiftYm } from '../src/core/sec.js';
import { loadTaiwanFundamentals } from '../src/core/tw.js';

const http = new Http('.cache/http');
for (const id of process.argv.slice(2)) {
  const f = await loadTaiwanFundamentals(http, id);
  const by = new Map((f.monthlyRevenue ?? []).map((m) => [m.ym, m.revenue]));
  const rows = f.quarters.slice(-9).map((q) => {
    const ms = [shiftYm(q.ym, -2), shiftYm(q.ym, -1), q.ym];
    const sum = ms.every((m) => by.has(m)) ? ms.reduce((s, m) => s + (by.get(m) ?? 0), 0) : null;
    return `${q.label} rev=${((q.revenue ?? 0) / 1e8).toFixed(0)} eps=${q.epsDiluted ?? 'NA'} ni=${((q.netIncome ?? 0) / 1e8).toFixed(0)} 月合計/季=${sum && q.revenue ? (sum / q.revenue).toFixed(3) : 'NA'}`;
  });
  console.log(`== ${id} ${f.profile.name} ${f.profile.sicDescription} 月營收 ${f.monthlyRevenue?.length ?? 0} 筆，最後 ${f.monthlyRevenue?.at(-1)?.ym}\n${rows.join('\n')}`);
}
