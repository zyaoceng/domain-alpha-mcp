/** 用真正的 MCP 客戶端經 stdio 跑一次完整流程，確認工具都能用。用法：npx tsx scripts/mcp-smoke.ts [TICKER] */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// 練習腳本沒有真人在回答，關掉選題關卡
process.env.DOMAIN_ALPHA_MIN_REPLY_SECONDS = '0';

const ticker = process.argv[2] ?? 'COST';
const home = process.argv[3] ?? './workspace-smoke';
const transport = new StdioClientTransport({
  command: 'npx',
  args: ['tsx', 'src/mcp/stdio.ts'],
  env: { ...process.env, DOMAIN_ALPHA_HOME: home } as Record<string, string>,
});
const client = new Client({ name: 'smoke', version: '0.0.1' });
await client.connect(transport);

const tools = await client.listTools();
console.log(`工具 ${tools.tools.length} 個：${tools.tools.map((t) => t.name).join(', ')}`);
console.log(`instructions 長度：${client.getInstructions()?.length ?? 0}`);

async function call(name: string, args: Record<string, unknown>, show = 900): Promise<string> {
  const res = await client.callTool({ name, arguments: args });
  const content = res.content as { type: string; text?: string }[];
  const text = content.map((c) => c.text ?? '').join('\n');
  console.log(`\n===== ${name} ${res.isError ? '【錯誤】' : ''}（${text.length} 字）=====\n${text.slice(0, show)}${text.length > show ? '\n…' : ''}`);
  return text;
}

const brief = await call('research_start', { ticker }, 2600);
const nextLabel = /\| (\dQ\d\d) \|/.exec(brief)?.[1] ?? '1Q27';
await call('save_user_edge', { ticker, relationship: '每週去賣場採買的會員', observations: ['週末停車場比去年難停', '會員費調漲後身邊沒有人退會'] });
const q = await call('define_core_question', {
  ticker,
  chosen_by: 'user_own',
  user_words: '我想知道會員費漲價之後，會員數和來客數有沒有掉',
  question: '會員費漲價之後，會員數和來客數有沒有掉',
  definition: '會員費收入 ＝ 付費會員數 × 平均每人會員費；漲價有沒有傷到需求，看的是續約率與來客數',
  metric: '下一季會員費收入（百萬美元），因為它直接等於會員數乘上費率',
  unit: '百萬美元',
  counts_as_answer: '付費會員數與平均費率各自的變化',
  not_an_answer: '匯率與新開店帶來的會員增加不算漲價的效果',
});
const qid = /question_id：(\S+)/.exec(q)?.[1] ?? '';
await call(
  'build_equation_chain',
  {
    ticker,
    question_id: qid,
    steps: [
      { id: 'members', label: '付費會員數（百萬人）', value: 81, low: 80, high: 82.5, source: '公司財報 2026 Q4（示範數字）', kind: 'fact' },
      { id: 'renewal', label: '續約率', value: 0.9, low: 0.88, high: 0.93, source: '使用者的觀察：身邊沒有人退會', kind: 'assumption', hard_max: 1 },
      { id: 'fee', label: '平均每人每季會員費（美元）', value: 17.5, low: 17, high: 18, source: '年費 65 與 130 美元加權（示範數字）', kind: 'inference' },
      { id: 'fee_income', label: '會員費收入', formula: 'members * renewal * fee', unit: '百萬美元' },
    ],
    output: 'fee_income',
    cross_checks: [{ label: '上一季實際會員費收入加成長', low: 1250, high: 1330, source: '公司財報（示範數字）' }],
    compare_to: { value: 1290, name: '賣方共識（示範數字）' },
  },
  2200,
);
await call('record_evidence', { ticker, items: [{ metric: 'revenue', period: nextLabel, low: 68000, high: 69500, unit: 'usd_millions', source_type: 'company', source_name: '示範：財測', date: '2026-10-08' }] });
await call('set_assumptions', { ticker, items: [{ key: 'op_margin', period: nextLabel, value: 3.9, low: 3.7, high: 4.1, unit: 'pct', basis: '示範：會員費占比提高' }] }, 1800);
await call('set_valuation', { ticker, method: 'pe', bear: { multiple: 38, probability: 25 }, base: { multiple: 48, probability: 50 }, bull: { multiple: 55, probability: 25 } });
await call('save_answer', { ticker, question_id: qid, answer: '沒有掉：續約率維持九成，會員費收入下一季約 12.8 億美元，比共識略低 1%。', falsifier: '續約率低於 88%' });
await call('generate_report', { ticker, kind: 'deep' }, 1500);
await call('lock_prediction', { ticker, confidence: 60 });
await call('ledger', {});
await call('check_accuracy', { ticker }, 1200);
await call('list_research', {});
await call('research_start', { ticker: '2330' });
await client.close();
