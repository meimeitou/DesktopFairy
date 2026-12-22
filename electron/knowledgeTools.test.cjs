const { getBuiltinTools } = require('./ai/agentStreamShared.cjs');
const { executeAgentTool } = require('./agentTools.cjs');
const { dispatchToolApproval } = require('./agentToolApproval.cjs');
const service = require('./knowledge/vaultService.cjs');

const writes = ['kb_create', 'kb_edit', 'kb_delete'];
const vault = { id: 'notes', name: '笔记库' };
beforeEach(() => {
  vi.spyOn(service, 'listBases').mockReturnValue([vault]);
  vi.spyOn(service, 'validIds').mockImplementation((ids) => ids.filter((id) => id === vault.id));
  vi.spyOn(service, 'mutateNote').mockResolvedValue({ path: 'note.md' });
});
afterEach(() => vi.restoreAllMocks());

async function run(name, chatMode, approve = true, ids = [vault.id]) {
  const approvals = [];
  const args = { baseId: vault.id, path: 'note.md', targetLabel: 'forged', content: 'test' };
  const result = await executeAgentTool({ id: name, function: { name, arguments: JSON.stringify(args) } }, {
    requestId: 'kb-test', agentConfig: { chatMode }, knowledgeBaseIds: ids,
    safeSend(_channel, event) {
      if (event.status !== 'awaiting_approval') return;
      approvals.push(JSON.parse(event.toolArgs));
      queueMicrotask(() => dispatchToolApproval(event.approvalId, approve));
    },
  });
  return { result, approvals };
}

it.each(writes)('blocks %s in plan mode and outside the selected vaults', async (name) => {
  const names = getBuiltinTools({ chatMode: 'plan' }, 'local', [vault.id]).map((d) => d.function.name);
  expect(names).not.toContain(name);
  expect(names).toContain('kb_read');
  expect((await run(name, 'plan')).result.denied).toBe(true);
  expect(JSON.parse((await run(name, 'full-auto', true, ['other'])).result.resultText).ok).toBe(false);
  expect(service.mutateNote).not.toHaveBeenCalled();
});

it.each(writes)('applies existing approvals to %s and shows the actual vault', async (name) => {
  for (const mode of ['normal', 'smart']) {
    const { result, approvals } = await run(name, mode, false);
    expect(approvals).toEqual([expect.objectContaining({ targetLabel: vault.name })]);
    expect(result.denied).toBe(true);
  }
  expect(service.mutateNote).not.toHaveBeenCalled();
  expect((await run(name, 'normal')).approvals).toHaveLength(1);
  expect((await run(name, 'full-auto')).approvals).toHaveLength(0);
  expect(service.mutateNote).toHaveBeenCalledTimes(2);
});
