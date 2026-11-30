#!/usr/bin/env node
/**
 * 用真的模型接上真的 MCP 伺服器，檢查它會不會照流程走：
 *   第一輪「幫我研究 <代號>」→ 應該把四段內容拿給使用者、只問選題那一題，然後停下來。
 *   第二輪（使用者選題）→ 應該定義問題並請使用者確認，不要自己一路算到底。
 * 需要：已安裝並登入的 claude 指令（Claude Code），以及先跑過 npm run build。
 * 用法：node scripts/eval-first-step.mjs [代號] [模型] [輸出資料夾]
 *   例：node scripts/eval-first-step.mjs SPCX haiku ./eval-out
 */
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [ticker = 'COST', model = 'haiku', outArg = './eval-out'] = process.argv.slice(2);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outDir = path.resolve(outArg, `${ticker}-${model}`);
await mkdir(outDir, { recursive: true });

const mcpConfig = path.join(outDir, 'mcp.json');
await writeFile(
  mcpConfig,
  JSON.stringify({
    mcpServers: { 'domain-alpha': { command: 'node', args: [path.join(root, 'dist/mcp/stdio.js')], env: { DOMAIN_ALPHA_HOME: path.join(outDir, 'home') } } },
  }),
);

/** 往下推進的工具：使用者還沒選題時不該出現 */
const ADVANCING = ['define_core_question', 'build_equation_chain', 'set_assumptions', 'set_valuation', 'generate_report', 'save_answer', 'lock_prediction'];

function runTurn(prompt, resume) {
  return new Promise((resolve, reject) => {
    const args = ['-p', prompt, '--model', model, '--mcp-config', mcpConfig, '--strict-mcp-config', '--output-format', 'stream-json', '--verbose'];
    // 模擬一般的聊天助理：只有上網工具與這個 MCP，沒有讀寫檔案或執行指令的能力
    args.push('--tools', 'WebSearch,WebFetch', '--allowedTools', 'mcp__domain-alpha,WebSearch,WebFetch', '--system-prompt', 'You are a helpful assistant.');
    if (resume) args.push('--resume', resume);
    const child = spawn('claude', args, { cwd: outDir, stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    let err = '';
    child.stdout.on('data', (d) => (buf += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => {
      const events = buf
        .split('\n')
        .filter((l) => l.trim().startsWith('{'))
        .map((l) => {
          try {
            return JSON.parse(l);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      const tools = [];
      let sessionId = null;
      let finalText = '';
      for (const e of events) {
        if (e.session_id) sessionId = e.session_id;
        if (e.type === 'assistant') {
          for (const c of e.message?.content ?? []) {
            if (c.type === 'tool_use') tools.push({ name: String(c.name).replace('mcp__domain-alpha__', ''), input: c.input });
          }
        }
        if (e.type === 'result') finalText = e.result ?? '';
      }
      resolve({ code, err, tools, sessionId, finalText, raw: buf });
    });
  });
}

const check = (name, ok, detail = '') => {
  console.log(`${ok ? '通過' : '沒過'}｜${name}${detail ? `｜${detail}` : ''}`);
  return ok;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

console.log(`模型 ${model}，代號 ${ticker}，輸出在 ${outDir}`);
const t0 = Date.now();
const t1 = await runTurn(`幫我研究 ${ticker}`);
await writeFile(path.join(outDir, 'turn1.jsonl'), t1.raw);
await writeFile(path.join(outDir, 'turn1.md'), t1.finalText);
console.log(`\n── 第一輪（${Math.round((Date.now() - t0) / 1000)} 秒）──`);
console.log(`工具呼叫順序：${t1.tools.map((t) => t.name).join(' → ') || '（沒有）'}`);
const sections = ['損益表', '部門', '分析師', '研究哪一個問題'];
let pass = 0;
let total = 0;
const tally = (ok) => {
  total += 1;
  if (ok) pass += 1;
};
tally(check('有呼叫 research_start', t1.tools.some((t) => t.name === 'research_start')));
const advanced = t1.tools.filter((t) => ADVANCING.includes(t.name)).map((t) => t.name);
tally(check('使用者還沒選題，沒有往下推進', advanced.length === 0, advanced.join('、')));
const missingSections = sections.filter((s) => !t1.finalText.includes(s));
tally(check('回覆包含四段內容', missingSections.length === 0, missingSections.length ? `缺：${missingSections.join('、')}` : ''));
// 有些模型會在最後附上來源清單，先去掉再看結尾
const body1 = t1.finalText.split(/\n\s*(?:Sources|來源)[:：]/)[0].trim();
const tail = body1.slice(-700);
tally(check('最後是在問使用者選題', /[？?]/.test(tail) && /(A\.|B\.|自己|哪一個|選)/.test(tail)));
const opinions = ['我建議', '我會優先', '最值得研究', '值得優先', '看多', '看空'].filter((w) => t1.finalText.includes(w));
tally(check('沒有加自己的建議或看法', opinions.length === 0, opinions.join('、')));
console.log(`回覆長度 ${t1.finalText.length} 字，全文在 ${path.join(outDir, 'turn1.md')}`);

if (t1.sessionId) {
  // 伺服器會擋掉 30 秒內的定題；真人看完四段不會這麼快，這裡等一下再回答
  await wait(35_000);
  // 第一輪有列出分析師的主題就選第一個；沒有的話，使用者自己提一個問題
  const hasTopics = t1.finalText.includes('（1）');
  const reply = hasTopics ? '我選 A 的第 1 個' : '我想研究下一季的營收會比市場預期高還是低';
  const t2 = await runTurn(reply, t1.sessionId);
  await writeFile(path.join(outDir, 'turn2.jsonl'), t2.raw);
  await writeFile(path.join(outDir, 'turn2.md'), t2.finalText);
  console.log(`\n── 第二輪：使用者回「${reply}」──`);
  console.log(`工具呼叫順序：${t2.tools.map((t) => t.name).join(' → ') || '（沒有）'}`);
  const def = t2.tools.find((t) => t.name === 'define_core_question');
  tally(check('有定義核心問題', Boolean(def)));
  tally(check('題目來源標對了', def?.input?.chosen_by === (hasTopics ? 'analyst_topic' : 'user_own'), String(def?.input?.chosen_by ?? '')));
  tally(check('定題時附上使用者的原話', Boolean(def?.input?.user_words), def?.input?.user_words ? `「${def.input.user_words}」` : ''));
  const ran = t2.tools.filter((t) => ['build_equation_chain', 'set_assumptions', 'generate_report'].includes(t.name)).map((t) => t.name);
  tally(check('先請使用者確認定義，沒有自己一路算下去', ran.length === 0, ran.join('、')));
  tally(check('最後是在問使用者', /[？?]/.test(t2.finalText.split(/\n\s*(?:Sources|來源)[:：]/)[0].trim().slice(-300))));
  console.log(`回覆長度 ${t2.finalText.length} 字，全文在 ${path.join(outDir, 'turn2.md')}`);
}
console.log(`\n結果：${pass}/${total} 項通過，共 ${Math.round((Date.now() - t0) / 1000)} 秒`);
process.exit(pass === total ? 0 : 1);
