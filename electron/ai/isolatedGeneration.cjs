const { mkdtemp, rm } = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');

async function isolatedGeneration(apiConfig, input, signal, prompt, parse) {
  const sdk = await import('@earendil-works/pi-coding-agent');
  signal.throwIfAborted();
  const scratch = await mkdtemp(path.join(tmpdir(), 'desktopfairy-suggest-'));
  let session;
  const stop = () => void session?.abort();
  try {
    const { modelRuntime, model } = await require('./piAgent.cjs').createModel(sdk, scratch, apiConfig);
    const settingsManager = sdk.SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
    const resourceLoader = new sdk.DefaultResourceLoader({
      cwd: scratch, agentDir: scratch, settingsManager, systemPrompt: prompt,
      // Pi adds <cwd> even to custom prompts. The sandbox is not the user's
      // terminal (especially over SSH). Project only the supplied system text.
      extensionFactories: [pi => {
        pi.on('before_agent_start', () => ({ systemPrompt: prompt }));
      }],
      noContextFiles: true, noSkills: true, noPromptTemplates: true, noThemes: true, noExtensions: true,
    });
    await resourceLoader.reload();
    ({ session } = await sdk.createAgentSession({
      cwd: scratch, agentDir: scratch, modelRuntime, model, settingsManager, resourceLoader,
      sessionManager: sdk.SessionManager.inMemory(), tools: [], customTools: [], noTools: 'all', thinkingLevel: 'off',
    }));
    if (session.getActiveToolNames().length) throw new Error('生成工具隔离失败');
    let reply;
    session.subscribe(event => {
      if (event.type === 'turn_end') reply = event.message;
    });
    signal.throwIfAborted();
    signal.addEventListener('abort', stop, { once: true });
    await session.prompt(JSON.stringify(input), { expandPromptTemplates: false });
    signal.throwIfAborted();
    if (!reply || reply.stopReason !== 'stop') throw new Error('生成失败，请检查模型配置后重试');
    return parse(reply.content.filter(p => p.type === 'text').map(p => p.text).join(''));
  } finally {
    signal.removeEventListener('abort', stop);
    session?.dispose();
    await rm(scratch, { recursive: true, force: true });
  }
}

module.exports = { isolatedGeneration };
