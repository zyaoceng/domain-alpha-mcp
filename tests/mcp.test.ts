import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Http, HttpError, type FetchLike } from '../src/core/http.js';
import { newCase, resolveWorkspace, saveCase } from '../src/core/store.js';
import type { Ctx } from '../src/core/workflow.js';
import { buildServer } from '../src/mcp/server.js';

let client: Client;
let ctx: Ctx;
let fetchCount = 0;

const text = (res: unknown): string => {
  const content = (res as { content: { text?: string }[] }).content;
  return content.map((c) => c.text ?? '').join('\n');
};

beforeAll(async () => {
  // 選題關卡（要等使用者回答才定題）另外有專門的測試；其餘測試先關掉
  process.env.DOMAIN_ALPHA_MIN_REPLY_SECONDS = '0';
  const home = await mkdtemp(path.join(os.tmpdir(), 'domain-alpha-test-'));
  const ws = resolveWorkspace(home);
  // 測試不連網：任何對外請求都回 503
  const offline: FetchLike = async () => {
    fetchCount += 1;
    return { ok: false, status: 503, text: async () => '' };
  };
  ctx = { ws, http: new Http(path.join(ws.cacheDir, 'http'), offline) };
  const server = buildServer(ctx);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
});

afterAll(async () => {
  await client.close();
});

describe('MCP 伺服器', () => {
  it('應該列出 18 個工具，而且每個都有說明與輸入格式', async () => {
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(18);
    expect(tools.map((t) => t.name)).toContain('research_start');
    for (const t of tools) {
      expect(t.description?.length ?? 0).toBeGreaterThan(40);
      expect(t.inputSchema.type).toBe('object');
    }
  });

  it('應該在初始化時告訴對話端怎麼用', () => {
    expect(client.getInstructions()).toContain('research_start');
  });

  it('應該在工作區是空的時候請使用者先給代號', async () => {
    expect(text(await client.callTool({ name: 'list_research', arguments: {} }))).toContain('還沒有研究過');
  });

  it('應該在資料來源連不上時回白話的錯誤而不是當掉', async () => {
    const res = await client.callTool({ name: 'research_start', arguments: { ticker: '2330' } });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain('暫時抓不到資料');
    expect(text(res)).toContain('給助理');
  });

  it('應該在代號找不到時要求助理停下來，不要自己另寫研究架構', async () => {
    const res = await client.callTool({ name: 'research_start', arguments: { ticker: 'ZZNOPE' } });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain('找不到代號 ZZNOPE');
    expect(text(res)).toContain('不要改用你自己的知識');
    expect(text(res)).toContain('停下來問他下一步');
  });

  it('應該擋住助理沒等使用者選題就定義核心問題', async () => {
    process.env.DOMAIN_ALPHA_MIN_REPLY_SECONDS = '30';
    try {
      await saveCase(ctx.ws, { ...newCase('GATE', 'Gate Corp', 'zh-TW'), firstStepShownAt: new Date().toISOString() });
      const args = { ticker: 'gate', chosen_by: 'user_own', user_words: '我想研究需求', question: '需求', definition: 'd', metric: 'm', unit: '%', counts_as_answer: 'a', not_an_answer: 'n' };
      const tooSoon = await client.callTool({ name: 'define_core_question', arguments: args });
      expect(tooSoon.isError).toBe(true);
      expect(text(tooSoon)).toContain('使用者還沒有機會看完並選題');
      // 使用者過了一分鐘才回答：放行
      await saveCase(ctx.ws, { ...newCase('GATE', 'Gate Corp', 'zh-TW'), firstStepShownAt: new Date(Date.now() - 60_000).toISOString() });
      const ok = await client.callTool({ name: 'define_core_question', arguments: args });
      expect(ok.isError).toBeFalsy();
      expect(text(ok)).toContain('這樣定義對嗎');
    } finally {
      process.env.DOMAIN_ALPHA_MIN_REPLY_SECONDS = '0';
    }
  });

  it('應該擋住助理拿別的題目頂替分析師的主題', async () => {
    const args = { ticker: 'topic', chosen_by: 'analyst_topic', user_words: '我選 A 的第 1 個', question: '需求是加速還是放緩', definition: 'd', metric: 'm', unit: '%', counts_as_answer: 'a', not_an_answer: 'n' };
    await saveCase(ctx.ws, newCase('TOPIC', 'Topic Corp', 'zh-TW'));
    const none = await client.callTool({ name: 'define_core_question', arguments: args });
    expect(none.isError).toBe(true);
    expect(text(none)).toContain('還沒有整理出分析師的提問');

    await saveCase(ctx.ws, { ...newCase('TOPIC', 'Topic Corp', 'zh-TW'), qaTopics: [{ topic: '算力部署', count: 7, examples: [] }] });
    const wrong = await client.callTool({ name: 'define_core_question', arguments: { ...args, analyst_topic: '需求' } });
    expect(wrong.isError).toBe(true);
    expect(text(wrong)).toContain('必須是記錄過的：算力部署');
    const right = await client.callTool({ name: 'define_core_question', arguments: { ...args, question: '算力部署', analyst_topic: '算力部署' } });
    expect(right.isError).toBeFalsy();
  });

  it('應該要求定題時附上使用者的原話', async () => {
    await saveCase(ctx.ws, newCase('WORDS', 'Words Corp', 'zh-TW'));
    const res = await client.callTool({ name: 'define_core_question', arguments: { ticker: 'words', question: '需求', definition: 'd', metric: 'm', unit: '%', counts_as_answer: 'a', not_an_answer: 'n' } });
    expect(res.isError).toBe(true);
  });

  it('應該在還沒備料就記錄數字時提醒先執行 research_start', async () => {
    const res = await client.callTool({
      name: 'record_evidence',
      arguments: { ticker: 'ZZZZ', items: [{ metric: 'revenue', value: 1, source_type: 'company', source_name: 'x', date: '2026-01-01' }] },
    });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain('research_start');
  });

  it('應該存下核心問題並算出算式鏈、反推市場隱含值', async () => {
    await saveCase(ctx.ws, newCase('TEST', 'Test Corp', 'zh-TW'));
    const q = text(
      await client.callTool({
        name: 'define_core_question',
        arguments: { ticker: 'test', chosen_by: 'user_own', user_words: '我想研究新店能不能帶動營收', question: '新店能不能帶動營收', definition: '營收＝門市數×單店營收', metric: '下一季營收', unit: '百萬美元', counts_as_answer: '門市數與單店營收', not_an_answer: '匯率', linked_assumption: { key: 'revenue', period: 'Q1 FY27' } },
      }),
    );
    const id = /question_id：(\S+)/.exec(q)?.[1] ?? '';
    expect(id).toMatch(/^q_/);
    const out = text(
      await client.callTool({
        name: 'build_equation_chain',
        arguments: {
          ticker: 'TEST',
          question_id: id,
          steps: [
            { id: 'stores', label: '門市數', value: 100, low: 95, high: 105, source: '年報' },
            { id: 'sales', label: '單店營收', value: 2, low: 1.5, high: 3 },
            { id: 'rev', label: '營收', formula: 'stores * sales' },
          ],
          output: 'rev',
          compare_to: { value: 250, name: '賣方共識' },
          apply_to_model: true,
          output_unit: 'usd_millions',
        },
      }),
    );
    expect(out).toContain('結果：200.00 百萬美元');
    expect(out).toContain('最弱的一步：單店營收');
    expect(out).toContain('得是 2.500');
    const saved = JSON.parse(await readFile(path.join(ctx.ws.root, 'TEST', 'case.json'), 'utf8')) as { overrides: { key: string; period: string; value: number }[] };
    expect(saved.overrides[0]).toMatchObject({ key: 'revenue', period: '1Q27', value: 200e6 });
  });

  it('應該提供 research 這個 prompt', async () => {
    const p = await client.getPrompt({ name: 'research', arguments: { ticker: 'NVDA' } });
    expect(JSON.stringify(p.messages)).toContain('research_start');
  });
});

describe('HTTP 快取', () => {
  it('應該在來源回錯誤時丟出帶狀態碼的錯誤', async () => {
    await expect(ctx.http.getText('https://example.com/a')).rejects.toBeInstanceOf(HttpError);
    expect(fetchCount).toBeGreaterThan(0);
  });

  it('應該在快取有效時不重複對外請求', async () => {
    let calls = 0;
    const once: FetchLike = async () => {
      calls += 1;
      return { ok: true, status: 200, text: async () => '{"a":1}' };
    };
    const http = new Http(path.join(ctx.ws.cacheDir, 'http2'), once);
    expect(await http.getJson('https://example.com/data.json')).toEqual({ a: 1 });
    expect(await http.getJson('https://example.com/data.json')).toEqual({ a: 1 });
    expect(calls).toBe(1);
  });
});
