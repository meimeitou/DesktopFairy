// Opt in with DF_SMOKE_ASSIST=real node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs
// Uses the active agent's paid provider. Only synthetic terminal examples may be sent.
// No credentials in the fixture profile, renderer, diagnostic output or screenshots.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');

function activeModel(file) {
  const settings = JSON.parse(readFileSync(file, 'utf8'));
  const snapshot = require('../electron/settingsSnapshot.cjs');
  const original = snapshot.getSnapshot();
  try {
    snapshot.setSnapshot(settings);
    const { apiConfig, error } = snapshot.resolveForSend({ agentConfig: { id: settings.activeChatAgentId } });
    assert(apiConfig, error || 'Configure an active agent model before running this test');
    // Resolve only the selected provider. Loading every setting here would
    // needlessly access saved SSH credentials and unrelated models.
    const ref = apiConfig.apiKey?.$desktopFairyKeychain;
    if (ref) apiConfig.apiKey = require('../electron/settingsKeychain.cjs').read(ref);
    assert.equal(typeof apiConfig.apiKey,'string','Unsupported provider credential format');
    return apiConfig;
  } finally {
    snapshot.setSnapshot(original);
  }
}

module.exports = file => {
  const api = activeModel(file);
  console.log('Real Pi terminal model:',api.modelName);
  const suggestions = require('../electron/ai/terminalSuggestion.cjs');
  const generate = suggestions.generate;
  const calls = [];
  // Substitute only the in-memory provider credentials for this isolated Electron run.
  // The app's IPC, prompt, Pi SDK, parsing, safety checks and renderer are unchanged.
  suggestions.generate = async (config, input, signal) => {
    assert.equal(config.modelName, 'fixture');
    const started = Date.now();
    calls.push(input);
    const result = await generate(api, input, signal);
    console.log('Pi',input.platform,input.shell,input.mode,Date.now()-started+'ms',
      result.kind, result.kind === 'command' ? result.command.slice(0,100) + ' cautions=' + result.cautions.length :
        (result.text || result.question).slice(0,90));
    return result;
  };

  return async ({ shell, key, type, ready, wait, evaluate, btn, panel, view, field, visible, shot, click, state, read, auto, write }) => {
    const el = selector => 'document.querySelector('+JSON.stringify(panel+' '+selector)+')';
    const mark = 'DF_ECHO_436';
    const start = calls.length;
    const result = async (mode, condition) => {
      const deadline = Date.now()+36000;
      while (Date.now() < deadline) {
        const [error, value] = await evaluate(`[${el('.ta-error')}?.textContent || ${el('.ta-completions .ta-row small')}?.textContent, ${condition}]`);
        if (value) {
          assert.equal(calls.at(-1)?.mode, mode);
          assert.equal(calls.at(-1).platform, shell === 'local' ? process.platform : 'SSH (unknown OS)');
          return value;
        }
        if (error && !error.includes('已开启')) throw Error(shell+' '+mode+' '+error);
        await delay(140);
      }
      throw Error('No response for '+shell+' '+mode);
    };
    const slash = async (mode, question) => {
      const before = await state();
      await type(mode === 'ask' ? '/' : '/'+mode);
      await key(mode === 'ask' ? 'Space' : 'Enter');
      if (question) await field('命令需求',question);
      if (!question) await visible('pre');
      await btn('生成',panel);
      await result(mode,el('.ta-card')+'?.innerText');
      const reply = await evaluate(`Array.from(document.querySelectorAll('${panel} .ta-card p'), p => p.textContent).join(' ')`);
      assert.equal((await state()).epoch, before.epoch, mode+' changed terminal input');
      await shot('live-'+shell+'-'+mode);
      return reply;
    };
    const close = async () => {
      await click(panel+' .ta-close');
      await wait(() => evaluate(`document.activeElement === document.querySelector('${view}.xterm textarea')`),'terminal focus after closing assistant');
      await delay(90);
    };
    const run = async command => {
      const before = (await state()).latest?.commandId;
      if (command) await write(command+'\r');
      else await key('Enter');
      await wait(async () => (await state()).latest?.commandId !== before, 'next command');
      await ready();
    };

    const answer = await slash('ask','请用中文简短说明 pwd 命令会显示什么，不要生成新命令。');
    assert.match(answer,/当前|目录|路径/);
    assert.doesNotMatch(answer,/desktopfairy-suggest-|\/var\/folders\//);
    assert.deepEqual(calls.at(-1).context,{});
    await close();
    await slash('cmd','请用 echo 打印标记 '+mark+'，只需 echo、一个空格和标记，不用引号或其他参数。');
    const command = await evaluate(el('.tc-code')+'?.textContent');
    assert.equal(command, 'echo '+mark, 'never execute arbitrary generated output');
    await btn('填入终端',panel);
    await wait(async () => (await state()).activity === 'editing','manual submit');
    assert.equal((await state()).recent.length,4);
    await run();
    assert.equal((await read()).text, command);
    assert.match(await slash('explain'),/输出|打印|显示/);
    assert.equal(calls.at(-1).context.evidence[0].text,command);
    await close();

    await type('git sta');
    await btn('AI 补全一次',panel);
    await btn('生成补全建议',panel);
    const completion = await result('complete',el('.ta-completions .ta-item code')+'?.textContent');
    assert.match(completion,/^git status(?:\s|$)/);
    assert.deepEqual(calls.at(-1).context,{});
    await shot('live-'+shell+'-completion');
    await key('Right');
    await visible('.ta-hint');
    assert.equal((await state()).activity,'editing');
    await btn('撤销',panel);
    await key('Escape');
    await write('\x03');
    await ready();

    await auto(true);
    await type('git log --onel');
    const automatic = await result('complete',el('.ta-completions .ta-item code')+'?.textContent');
    assert.match(automatic,/^git log --oneline(?:\s|$)/);
    await shot('live-'+shell+'-auto');
    await key('Escape');
    await write('\x03');
    await ready();
    await auto(false);
    console.log('PASS',shell,'single and automatic AI completion');
    await run("printf 'ready=17 failed=3\\n'");
    assert.match(await slash('analyze'),/17|十七/);
    assert.equal(calls.at(-1).context.evidence[0].exitCode,0);
    await close();
    await run("sh -c 'echo DF_CONFIG_MISSING >&2; exit 23'");
    await visible('.ta-hint');
    const explicit = await slash('fix');
    assert.match(explicit,/exit|23|显式|主动|手动|模拟|人为/);
    assert.doesNotMatch(explicit,/DesktopFairy/i);
    assert.equal(calls.at(-1).context.evidence[0].exitCode,23);
    await shot('live-'+shell+'-explicit-exit');
    await close();
    await run("cd /dev/null");
    await visible('.ta-hint');
    const actual = await slash('fix');
    assert.match(actual,/目录|directory/i);
    assert.notEqual(calls.at(-1).context.evidence[0].exitCode,0);
    await close();
    assert.match(await slash('summary'),/配置|缺少|缺失|DF_CONFIG_MISSING|失败|目录/);
    assert.equal(calls.at(-1).context.evidence.length,5);
    await btn('继续对话',panel);
    await wait(() => evaluate("Array.from(document.querySelectorAll('.chat-input-dock textarea')).some(t=>t.value.includes('终端助手建议') && t.value.includes('DF_CONFIG_MISSING'))"),'summary handoff');
    assert.equal(calls.length-start,9);
    console.log('PASS', shell, 'live ask, cmd, explain, completion, analyze, fix, summary and draft handoff');
  };
};

module.exports.activeModel = activeModel;
