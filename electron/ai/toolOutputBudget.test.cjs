const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { estimateTokens } = require('./contextTokens.cjs');
const { resolveContextWindow } = require('./contextWindow.cjs');
const { createToolResultStore, boundToolOutput } = require('./toolResultStore.cjs');

let root;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-budget-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });
const store = (topicId = 'topic') => createToolResultStore({ topicId, baseDir: () => root });

it('caps CJK and JSON results, preserves failure metadata, and isolates topic resources', async () => {
  const original = { ok: false, error: 'fetch failed', content: '中'.repeat(50000) };
  const output = await boundToolOutput(original, store(), 2000);
  expect(estimateTokens(JSON.stringify(output))).toBeLessThanOrEqual(2000);
  expect(output).toMatchObject({ ok: false, error: 'fetch failed', truncated: true });
  const page = await store().read(output.resultId, { maxTokens: 600 });
  expect(estimateTokens(page.content)).toBeLessThanOrEqual(600);
  await expect(store('other').read(output.resultId)).rejects.toThrow();
  await expect(store().read('../outside')).rejects.toThrow();
});

it('honors explicit routed context windows rather than an alias fallback', () => {
  expect(resolveContextWindow('gateway-alias', 1000000)).toBe(1000000);
  expect(resolveContextWindow('gateway-alias', -1)).toBe(128000);
});

it('keeps escaped output within budget and resumes reading without skipping characters', async () => {
  const original = { ok: true, content: '"\n\\中😀'.repeat(20000) + 'END-EVIDENCE' };
  const output = await boundToolOutput(original, store(), 1000);
  expect(estimateTokens(JSON.stringify(output))).toBeLessThanOrEqual(1000);
  expect(output.tail).toContain('END-EVIDENCE');
  expect(output.nextOffset).toBe(output.content.length);
  const page = await store().read(output.resultId, { offset: output.nextOffset, maxTokens: 500, maxSerializedTokens: 400 });
  expect(estimateTokens(JSON.stringify(page))).toBeLessThanOrEqual(400);
  expect(output.content + page.content).toBe(JSON.stringify(original).slice(0, page.nextOffset));
});

it('searches stored output by phrase, substrings and short Chinese queries with original offsets', async () => {
  const text = '敏感无关行\n'.repeat(8000) + '😀'.repeat(400) + ' UNIQUE_HTTP_503 "backend refused" 请重试\nbackend connected';
  const results = store();
  const resultId = await results.put(text);
  for (const query of ['"backend refused"', 'http_503', '重试']) {
    const { passages } = await results.search(resultId, { query, maxTokens: 220 });
    expect(passages.some(({ content }) => content.toLowerCase().includes(query))).toBe(true);
    for (const { offset, endOffset, content } of passages) {
      expect(text.slice(offset, endOffset)).toBe(content);
      expect(content.at(0)).not.toMatch(/[\uDC00-\uDFFF]/);
    }
  }
  expect(await results.search(resultId, { query: 'never-indexed', maxTokens: 220 })).toEqual({ resultId, passages: [] });
  await expect(store('other').search(resultId, { query: '重试' })).rejects.toThrow();
});

it('cancels search while a large output is being indexed', async () => {
  const { findResultPassages } = require('./resultSearch.cjs');
  const controller = new AbortController();
  const result = findResultPassages('unrelated log lines\n'.repeat(5000), 'timeout', 100, controller.signal);
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
});

it('publishes duplicate parallel resources atomically without incomplete reads', async () => {
  const text = '😀中'.repeat(10000);
  const ids = await Promise.all(Array.from({ length: 8 }, async () => {
    const resultId = await store().put(text);
    expect((await store().read(resultId)).content).toBeTruthy();
    return resultId;
  }));
  expect(new Set(ids).size).toBe(1);
  expect(fs.readdirSync(path.join(root, 'topic'))).toHaveLength(1);
});
