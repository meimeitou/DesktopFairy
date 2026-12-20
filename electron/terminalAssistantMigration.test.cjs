const fs = require('fs');
const os = require('os');
const path = require('path');
const { migrateTerminalSettings, migrateTerminalTopics, migrateTerminalFiles } = require('./terminalAssistantMigration.cjs');
const { backfillBuiltinAgents } = require('./settingsBackfill.cjs');

const dirs = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

describe('terminal assistant migration', () => {
  it('drops terminal and host assistants and remaps the active chat agent', () => {
    const input = {
      terminalAgentId: 'terminal-assistant',
      activeChatAgentId: 'terminal-assistant',
      agents: [
        { id: 'personal-assistant', disabledToolIds: ['Terminal', 'WebSearch'] },
        { id: 'terminal-assistant', modelName: 'custom-model', soul: '自定义人格' },
        { id: 'host-assistant', soul: 'old host' },
        { id: 'custom-1', name: '自定义' },
      ],
    };
    const next = migrateTerminalSettings(input);
    expect(next.agents.map((a) => a.id)).toEqual(['personal-assistant', 'custom-1']);
    expect(next.agents[0].disabledToolIds).toEqual(['WebSearch']);
    expect(next.agents[0].toolOverrides).toEqual({});
    expect(next.activeChatAgentId).toBe('personal-assistant');
    expect(next.terminalAgentId).toBeUndefined();
    expect(next.terminalAssistantVersion).toBe(2);
    expect(migrateTerminalSettings(next)).toEqual(next);
    expect(input.agents).toHaveLength(4);
    expect(backfillBuiltinAgents(next).agents.some((a) => a.id === 'host-assistant')).toBe(false);
    expect(backfillBuiltinAgents({ agents: [] }).agents.some((a) => a.id === 'personal-assistant')).toBe(true);
  });

  it('remaps legacy topic agent ids and keeps other bindings, host grants and cwd', () => {
    const host = { hostId: 'h1', grants: { h1: 'root@host:22' }, cwdByHost: { h1: { path: '/srv', identity: 'root@host:22' } } };
    const store = { activeId: 'desktop', activeHostId: 'remote', topics: [
      { id: 'desktop', agentId: 'personal-assistant', chatMode: 'normal' },
      { id: 'local', agentId: 'terminal-assistant', origin: 'terminal', knowledgeBaseIds: ['kb'] },
      { id: 'local2', agentId: 'other-agent', origin: 'terminal' },
      { id: 'remote', agentId: 'host-assistant', host, chatMode: 'plan' },
    ] };
    const next = migrateTerminalTopics(store);
    expect(next.topics[0]).toEqual(store.topics[0]);
    expect(next.topics[1]).toEqual({ ...store.topics[1], agentId: 'personal-assistant' });
    expect(next.topics[2]).toEqual(store.topics[2]);
    expect(next.topics[3]).toEqual({ ...store.topics[3], agentId: 'personal-assistant' });
    expect(next.activeHostId).toBe('remote');
    expect(migrateTerminalTopics(next)).toBe(next);
  });

  it('backs up both originals before writes and does not overwrite backups on retry', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-migrate-')); dirs.push(dir);
    const settingsFile = path.join(dir, 'da_settings.json'); const topicsFile = path.join(dir, 'topics.json');
    const settings = JSON.stringify({ agents: [{ id: 'terminal-assistant' }, { id: 'host-assistant' }] });
    const topics = JSON.stringify({ topics: [{ id: 'a', agentId: 'host-assistant', host: { hostId: 'h' } }] });
    fs.writeFileSync(settingsFile, settings); fs.writeFileSync(topicsFile, topics);
    migrateTerminalFiles(settingsFile, topicsFile);
    migrateTerminalFiles(settingsFile, topicsFile);
    expect(fs.readFileSync(path.join(dir, 'terminal-assistant-migration-v1', 'da_settings.json'), 'utf8')).toBe(settings);
    expect(fs.readFileSync(path.join(dir, 'terminal-assistant-migration-v1', 'topics.json'), 'utf8')).toBe(topics);
    expect(JSON.parse(fs.readFileSync(topicsFile)).topics[0].agentId).toBe('personal-assistant');
    expect(JSON.parse(fs.readFileSync(settingsFile)).agents.some((a) => a.id === 'terminal-assistant')).toBe(false);
  });

  it('leaves both files untouched when backup fails', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-migrate-fail-')); dirs.push(dir);
    const settingsFile = path.join(dir, 'settings.json'); const topicsFile = path.join(dir, 'topics.json');
    const settings = '{"agents":[{"id":"host-assistant"}]}'; const topics = '{"topics":[{"id":"a","agentId":"host-assistant"}]}';
    fs.writeFileSync(settingsFile, settings); fs.writeFileSync(topicsFile, topics);
    fs.writeFileSync(path.join(dir, 'terminal-assistant-migration-v1'), 'block directory');
    expect(() => migrateTerminalFiles(settingsFile, topicsFile)).toThrow();
    expect(fs.readFileSync(settingsFile, 'utf8')).toBe(settings);
    expect(fs.readFileSync(topicsFile, 'utf8')).toBe(topics);
  });
});
