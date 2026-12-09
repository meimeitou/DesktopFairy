afterEach(() => vi.restoreAllMocks());
const assert = require('node:assert/strict');
const { registerDecisionModelHandlers } = require('./decisionModelService.cjs');

let invoke;
registerDecisionModelHandlers({ handle(channel, handler) {
  assert.equal(channel, 'decision-model:test');
  invoke = handler;
} });

const config = { endpoint: 'https://example.test/v1/systemone', model: 'decision-model', apiKey: 'test-key' };
const sample = { state: { id: 1 }, questions: { escalate: { type: 'noul', instructions: '升级？' } } };

test('posts the SystemOne payload and raw authorization header to the configured URL', async () => {
  const answer = { escalate: true };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    assert.equal(url, config.endpoint);
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, config.apiKey);
    assert.equal(options.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(options.body), { model: config.model, ...sample });
    return Response.json(answer);
  });
  assert.deepEqual(await invoke(null, config, sample), answer);
});

test('rejects an empty question set before sending', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  await assert.rejects(invoke(null, config, { state: {}, questions: {} }), /questions/);
  assert.equal(fetch.mock.calls.length, 0);
});

test('surfaces HTTP errors and invalid JSON responses', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 401 }));
  await assert.rejects(invoke(null, config, sample), /HTTP 401/);
  fetch.mockImplementation(async () => new Response('invalid'));
  await assert.rejects(invoke(null, config, sample), /JSON/);
});

test('legacy tool overrides cannot expose or invoke the retired decision tool', async () => {
  const { getEnabledOpenAiToolDefinitions } = require('./agentBuiltinCatalog.cjs');
  const { executeBuiltinTool } = require('./agentBuiltinExecutors.cjs');
  const tools = getEnabledOpenAiToolDefinitions({ toolOverrides: { DecisionModel: true } });
  expect(tools.some(({ function: definition }) => definition.name === 'DecisionModel')).toBe(false);
  const request = vi.spyOn(globalThis, 'fetch');
  expect(JSON.parse(await executeBuiltinTool('DecisionModel', sample))).toMatchObject({ ok: false });
  expect(request).not.toHaveBeenCalled();
});
