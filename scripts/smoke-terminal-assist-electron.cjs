// Start Vite, then DF_SMOKE_ASSIST=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');

module.exports = async ({ realSettingsFile, dir, chat, local, wait, evaluate, click, requests, connect, port, password, until, field, btn, input, press }) => {
  const view = '.terminal-instance.active ';
  const panel = view + '.ta-panel';
  const visible = sel => until(panel + ' ' + sel);
  const shot = async name => {
    if (!process.env.DF_BLOCK_SHOTS) return;
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    await delay(250);
    writeFileSync(join(process.env.DF_BLOCK_SHOTS, name + '.png'), (await chat.capturePage()).toPNG());
  };
  chat.webContents.setBackgroundThrottling(false);
  chat.setSize(1320, 800);
  await click('[title="切换至深色模式"]');
  await wait(() => evaluate("document.documentElement.classList.contains('dark')"), 'dark theme');
  chat.show();
  chat.focus();
  const type = async text => {
    for (const c of text) {
      if (c === '/') await key('/');
      else if (realSettingsFile && /^[a-z -]$/.test(c)) {
        const code = c === ' ' ? 'Space' : c === '-' ? 'Minus' : 'Key'+c.toUpperCase();
        for (const type of ['keyDown','keyUp']) await chat.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
          type, key:c, code, windowsVirtualKeyCode:c==='-'?189:c.toUpperCase().charCodeAt(0), text:type==='keyDown'?c:''
        });
      } else await chat.webContents.insertText(c);
    }
    await delay(95);
  };
  const key = async keyCode => {
    if (keyCode === '/') {
      if (!chat.webContents.debugger.isAttached()) chat.webContents.debugger.attach('1.3');
      for (const type of ['keyDown','keyUp']) await chat.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
        type, key: '/', code: 'Slash', windowsVirtualKeyCode: 191, text: type === 'keyDown' ? '/' : ''
      });
    } else for (const type of ['keyDown', 'keyUp']) chat.webContents.sendInputEvent({type, keyCode});
    await delay(100);
  };
  const auto = enabled => evaluate(`import('/src/shared/settingsStore.ts').then(m => {
    m.setSettings(s => ({...s,terminal:{...s.terminal,assist:{...s.terminal.assist,ai:${enabled}}}}));
    return m.flushSettingsSave();
  })`);
  const live = realSettingsFile && require('./smoke-terminal-assist-real.cjs')(realSettingsFile);
  const shells = ['local','zsh','bash'];
  const only = live && process.env.DF_ASSIST_SHELL;
  if (only) assert(shells.includes(only), 'Expected local, zsh or bash');
  for (const shell of only ? [only] : shells) {
    const target = shell === 'local' ? local : await connect({kind:'quick',host:{id:shell,name:shell,host:'127.0.0.1',port,user:shell,authMethod:'password',password}});
    const state = () => evaluate(`window.electronAPI.invoke('terminal:command:state',${JSON.stringify({...target,includeRecent:true})})`);
    const ready = () => wait(async () => (await state()).activity === 'ready',shell + ' ready');
    const read = async () => evaluate(`window.electronAPI.invoke('terminal:command:read',${JSON.stringify({...target,commandId:(await state()).latest.commandId,field:'command'})})`);
    await ready();
    await input(target, 'printf DF_HISTORY\r');
    await wait(async () => (await state()).recent.length === 1,'initial history');
    await ready();
    await delay(260);
    await evaluate(`document.querySelector('${view}.xterm textarea').focus()`);
    await key('/');
    await visible('.ta-first');
    await shot('slash-'+shell);
    assert.equal((await state()).activity,'ready');
    if (shell === 'local') {
      await key('Space');
      await visible('[aria-label="命令需求"]');
      await field('命令需求', '查看内存占用最高的进程');
      await shot('ask');
      await key('Escape');
      await type('/skill');
      await key('Enter');
      await visible('.ta-card');
      await key('Escape');
      assert.equal((await state()).activity, 'ready');
      chat.setSize(985, 635);
      await delay(420);
      await key('/');
      await visible('.ta-first');
      await shot('narrow');
      assert(await evaluate(`(() => {
        const rect = document.querySelector('${panel}').getBoundingClientRect();
        const parent = document.querySelector('${view}.terminal-viewport').getBoundingClientRect();
        return rect.width > 220 && rect.left >= parent.left && rect.right <= parent.right && rect.top >= parent.top && rect.bottom <= parent.bottom;
      })()`));
      await key('Escape');
      chat.setSize(1320, 800);
      await delay(460);
      await key('/');
      await visible('.ta-first');
    }
    await type('usr/bin/true');
    await key('Enter');
    await wait(async () => (await state()).recent.length === 2,'normal absolute path');
    assert.equal((await read()).text,'/usr/bin/true');
    await ready();
    await type('printf DF');
    await until(view + '.ta-ghost');
    await shot('history-'+shell);
    await key('Right');
    await visible('.ta-hint');
    await key('Enter');
    await wait(async () => (await state()).recent.length === 3,'accepted completion');
    assert.equal((await read()).text,'printf DF_HISTORY');
    await ready();
    await type('gti --version');
    await visible('.ta-diff');
    await shot('typo-'+shell);
    await key('Right');
    await btn('撤销',panel);
    await visible('.ta-diff');
    await btn('应用修正',panel);
    await key('Enter');
    await wait(async () => (await state()).recent.length === 4,'corrected spelling');
    assert.equal((await read()).text,'git --version');
    await ready();
    if (live) {
      console.log('PASS',shell,'slash menu, absolute path, host history, correction with undo');
      await live({ shell, key, type, ready, wait, evaluate, btn, panel, view, field, visible, shot, click,
        state, read, auto, write: data => input(target, data) });
      assert.equal(requests.length,0,'unexpected request to model fixture');
      if (shell !== 'local') await input(target, 'exit\r');
      continue;
    }
    await type('/cmd');
    await key('Enter');
    await field('命令需求','生成打印命令');
    await btn('生成',panel);
    await visible('.tc-code');
    await shot('generated-'+shell);
    await btn('填入终端',panel);
    await wait(async () => (await state()).activity === 'editing', 'manual submit pending');
    await key('Enter');
    await wait(async () => (await state()).recent.length === 5,'inserted command');
    assert.equal((await read()).text,'printf DF_GENERATED');
    await input(target, "printf 'Port 5173 is already in use'; false\r");
    await wait(async () => (await state()).recent.length === 6,'failed command');
    await ready();
    await btn('分析错误',panel);
    await visible('pre');
    await shot('error-'+shell);
    await btn('生成',panel);
    await visible('.ta-card p');
    // Measure just the answer prefix. Only real mouse input should create the selection.
    const {start, end, y} = await evaluate(`(() => {
      const text = document.querySelector('${panel} .ta-card p').firstChild;
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, '分析完成'.length);
      const rect = range.getBoundingClientRect();
      return {start:Math.ceil(rect.left), end:Math.floor(rect.right), y:Math.round(rect.top + rect.height / 2)};
    })()`);
    for (const [type, x] of [['mouseMove',start], ['mouseDown',start], ['mouseMove',end], ['mouseUp',end]]) {
      chat.webContents.sendInputEvent({type, x, y, button:'left', clickCount:1,
        modifiers:type === 'mouseMove' && x === end ? ['leftButtonDown'] : []});
    }
    await wait(() => evaluate("window.getSelection().toString() === '分析完成'"), 'drag-select part of the assistant reply');
    assert(await evaluate("document.queryCommandEnabled('copy')"), 'native copy enabled for assistant selection');
    assert.match(JSON.stringify(requests.at(-1).messages),/5173/);
    assert.equal(requests.at(-1).tools?.length||0,0);
    assert.doesNotMatch(JSON.stringify(requests), /desktopfairy-suggest-/,'isolated working directory sent to the model');
    await btn('继续对话',panel);
    await wait(() => evaluate("Array.from(document.querySelectorAll('.chat-input-dock textarea')).some(t=>t.value.includes('分析完成'))"),'handoff');
    console.log('PASS',shell,'slash, absolute path, completion, correction, undo, generation, analysis and chat');
    await evaluate(`document.querySelector('${view}.xterm textarea').focus()`);
    await type('printf');
    await btn('AI 补全一次',panel);
    const count = requests.length;
    await btn('生成补全建议',panel);
    await wait(() => evaluate("document.querySelector('.terminal-instance.active .ta-ghost')?.textContent===' DF_PREFIX'"), 'model completion');
    assert.equal(requests.length,count+1);
    await key('Right');
    await visible('.ta-hint');
    await key('Enter');
    await wait(async () => (await state()).recent.length === 7,'AI completion');
    assert.equal((await read()).text, 'printf DF_PREFIX');
    await ready();
    await chat.webContents.insertText('查看内存');
    await btn('询问测试助手',panel);
    const original = await state();
    await field('命令需求','DF_NO_CHANGE');
    await btn('生成',panel);
    await btn('填入终端',panel);
    await btn('询问测试助手',panel);
    assert.equal((await state()).epoch, original.epoch, 'identical text must not simulate input');
    await btn('生成',panel);
    await btn('填入终端',panel);
    await btn('撤销',panel);
    await btn('询问测试助手',panel);
    assert.equal((await state()).epoch, original.epoch + 2, 'replace and undo each write exactly once');
    assert.equal((await state()).recent.length, 7, 'no automatic submission');
    console.log('PASS',shell,'unchanged suggestion, replacement and undo with no submission');
    await btn('生成',panel);
    await btn('填入终端',panel);
    await visible('.ta-hint');
    await key('Enter');
    await wait(async () => (await state()).recent.length === 8, 'converted demand');
    assert.equal((await read()).text,'printf DF_GENERATED');
    await ready();
    for (const mode of ['explain','analyze','summary','fix']) {
      await type('/'+mode);
      await key('Enter');
      await visible('pre');
      await btn('生成',panel);
      await visible('.ta-card p');
      assert.match(JSON.stringify(requests.at(-1).messages),new RegExp(mode));
      await click(panel+' .ta-close');
    }
    console.log('PASS',shell,'on-demand completion, natural language, explain, analyze, summary, fix');
    if (shell !== 'local') {
      await input(target, 'exit\r');
      continue;
    }

    const occupied = require('node:http').createServer();
    await new Promise(resolve => occupied.listen(0,'127.0.0.1',resolve));
    const conflict = occupied.address().port;
    try {
      writeFileSync(join(dir,'package.json'),JSON.stringify({private:true,scripts:{dev:'node dev.cjs'}}));
      writeFileSync(join(dir,'dev.cjs'),`
        const port = Number(process.argv[3]) || ${conflict};
        require('node:http').createServer((req,res) => { res.statusCode = req.method === 'HEAD' ? 200 : 405; res.end(); })
          .on('error', e => { console.error('Port ' + port + ' is already in use'); process.exitCode = 1; })
          .listen(port,'127.0.0.1',()=> console.log('Local: http://localhost:' + port + '/'));
      `);
      await input(target, "cd '" + dir + "'\r");
      await wait(async () => (await state()).recent.length === 9,'fixture directory');
      await ready();
      await input(target,'npm run dev\r');
      await wait(() => evaluate("document.querySelector('.terminal-instance.active .ta-panel')?.textContent.includes('换端口')"), 'port conflict');
      await press('分析错误',panel);
      await shot('port-check');
      await press('填入检查命令',panel);
      await wait(async () => (await state()).activity === 'editing', 'insert check');
      await key('Enter');
      await wait(() => evaluate("document.querySelector('.terminal-instance.active .ta-panel')?.textContent.includes('找到了占用进程')"), 'found listener');
      await shot('port-change');
      await press('填入新命令',panel);
      await wait(async () => (await state()).activity === 'editing', 'insert restart');
      await key('Enter');
      await press('验证服务',panel);
      await wait(() => evaluate("document.querySelector('.terminal-instance.active .ta-panel')?.textContent.includes('验证通过')"), 'HTTP 200');
      await shot('port-verified');
      await press('停止服务',panel);
      await ready();
      console.log('PASS detected local conflict, identified listener, switched port, verified live service and stopped it');
      await auto(true);
      const baseline = requests.length;
      await type('git l');
      await wait(() => evaluate("document.querySelector('.terminal-instance.active .ta-ghost')?.textContent===' DF_PREFIX'"), 'automatic suggestion');
      await shot('auto');
      await key('Escape');
      await input(target,'\x03');
      await ready();
      await auto(false);
      await type('git l');
      await delay(1100);
      assert.equal(requests.length, baseline + 1);
      await input(target,'\x03');
      await ready();
      const previous = (await state()).latest.commandId;
      await input(target,"printf '%s\\n' {1..90}\r");
      await wait(async () => (await state()).latest?.commandId !== previous,'scrollback output');
      await ready();
      await delay(200);
      chat.webContents.sendInputEvent({type:'mouseWheel',x:1000,y:330,deltaX:0,deltaY:1800,canScroll:true});
      await delay(350);
      await press('分析结果',view);
      await visible('pre');
      assert(await evaluate("!!document.querySelector('.terminal-instance.active .ta-ask')?.offsetWidth"), 'visible while reading scrollback');
      await shot('scrollback');
      await key('Escape');
      console.log('PASS persisted auto-complete preference, opt-out and manual analysis while scrolling');
    } finally { occupied.close(); }
  }
};
