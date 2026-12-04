const { executeBuiltinTool } = require('./agentBuiltinExecutors.cjs');

describe('remaining builtin executors', () => {
  it('keeps removed local tool ids out of the application executor', async () => {
    for (const name of ['Read', 'MultiEdit', 'read', 'glob', 'find']) {
      expect(JSON.parse(await executeBuiltinTool(name, {})).ok).toBe(false);
    }
  });

  it('requires a live terminal binding for the interactive Terminal tool', async () => {
    const result = JSON.parse(await executeBuiltinTool('Terminal', { command: 'printf unbound' }));
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('终端会话未绑定') });
  });
});
