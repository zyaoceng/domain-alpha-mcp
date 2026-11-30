/** 把產出的 Excel 讀回來印成文字，檢查公式與數值。用法：npx tsx scripts/xlsx-dump.ts 檔案.xlsx */
import ExcelJS from 'exceljs';

const wb = new ExcelJS.Workbook();
await wb.xlsx.readFile(process.argv[2]);
const ws = wb.worksheets[0];
console.log(`分頁：${wb.worksheets.map((w) => `${w.name}(${w.rowCount}x${w.columnCount})`).join('、')}`);
const show = (v: ExcelJS.CellValue): string => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object' && 'formula' in v) return `=${String(v.formula).slice(0, 46)} → ${typeof v.result === 'number' ? v.result.toFixed(2) : (v.result ?? '∅')}`;
  if (typeof v === 'number') return v.toFixed(2);
  return String(v).slice(0, 40);
};
const cols = (process.argv[3] ?? '1,9,10,11,12,13').split(',').map(Number);
for (let r = 1; r <= ws.rowCount; r++) {
  console.log(`${String(r).padStart(2)} | ${cols.map((c) => show(ws.getCell(r, c).value).padEnd(c === 1 ? 26 : 22)).join(' | ')}`);
}
let formulas = 0;
let withResult = 0;
ws.eachRow((row) => row.eachCell((cell) => {
  const v = cell.value;
  if (v && typeof v === 'object' && 'formula' in v) {
    formulas++;
    if (v.result !== undefined) withResult++;
  }
}));
console.log(`公式 ${formulas} 個，其中 ${withResult} 個帶有預先算好的值；註解範例：${ws.getCell(5, 9).note ? JSON.stringify(ws.getCell(5, 9).note).slice(0, 80) : '無'}`);
