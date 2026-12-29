const { buildToolSet } = require('./buildToolSet.cjs');
const { executeAgentTool } = require('../agentTools.cjs');

it('passes the policy reason from a denied result through to the model', async () => {
  vi.spyOn(require('../agentTools.cjs'), 'executeAgentTool').mockResolvedValue({
    denied: true,
    resultText: JSON.stringify({ ok: false, error: '只读模式禁止执行该操作' }),
  });
  const tools = buildToolSet([
    { type: 'function', function: { name: 'bash', description: '', parameters: { type: 'object', properties: {} } } },
  ], {});
  const output = await tools.bash.execute({}, { toolCallId: 'call-1' });
  expect(output).toEqual({ ok: false, error: '只读模式禁止执行该操作' });
});

it('falls back to the default message when a denial carries no parseable reason', async () => {
  vi.spyOn(require('../agentTools.cjs'), 'executeAgentTool').mockResolvedValue({
    denied: true,
    resultText: '当前排障任务不允许此工具',
  });
  const tools = buildToolSet([
    { type: 'function', function: { name: 'bash', description: '', parameters: { type: 'object', properties: {} } } },
  ], {});
  const output = await tools.bash.execute({}, { toolCallId: 'call-2' });
  expect(output).toEqual({ ok: false, error: 'User denied tool execution' });
});
