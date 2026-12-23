// DF_SMOKE_SFTP=1 DF_SFTP_OPENSSH=1 DF_STAGE5=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

module.exports = async ({
  folder,
  chat,
  evaluate,
  wait,
  click,
  visible,
  button,
  input,
  target,
  requests,
  connect,
}) => {
  const count = 1200;
  const name = (i) => "example-" + String(i).padStart(4, "0") + ".txt";
  for (let i = 0; i < count; i++) fs.writeFileSync(path.join(folder, name(i)), "");
  const item = (i) => '.sf-name[title="' + name(i) + '"]';
  const shot = async (label) => {
    if (process.env.DF_BLOCK_SHOTS)
      fs.writeFileSync(
        path.join(process.env.DF_BLOCK_SHOTS, label + ".png"),
        (await chat.capturePage()).toPNG(),
      );
  };
  const start = Date.now();
  await click(button);
  await visible(item(0));
  const mounted = await evaluate("document.querySelectorAll('.sf-entry').length");
  console.log(
    "SFTP directory",
    count,
    "mounted",
    mounted,
    "open ms (includes SSH & polling)",
    Date.now() - start,
  );
  await click(item(0));
  await evaluate("const list=document.querySelector('.sf-list'); list.scrollTop=list.scrollHeight");
  await visible(item(count - 1));
  await evaluate(
    `document.querySelector('${item(count - 1)}').dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}))`,
  );
  await wait(() => evaluate("document.querySelector('.sf-heading input').checked"), "range across viewport");
  await shot("large");
  await click(".sf-heading button");
  const alerts = () => evaluate("document.body.innerText.split('一次最多下载 100 项').length-1");
  await wait(async () => (await alerts()) > 0, "limit notice");
  assert.equal(await alerts(), 1);
  console.log("PASS single transfer limit notice");
  await click(".sf-heading input");
  await click(button);
  console.log("PASS SFTP first to last range and clear");
  const bar = ".terminal-instance.active .terminal-command-bar ";
  await click(bar + ".tc-history-toggle");
  await visible(".ch-panel");
  await click(bar + ".fw-toggle");
  await visible(".fw-panel");
  const popups = () =>
    evaluate(
      "document.querySelectorAll('.terminal-instance.active .tc-history,.terminal-instance.active .tc-composer,.terminal-instance.active .fw-panel').length",
    );
  console.log("history -> forward open popups:", await popups());
  await click(bar + ".tc-history-toggle");
  await visible(".ch-panel");
  console.log("forward -> history open popups:", await popups());

  assert(mounted < 80);
  assert.equal(await popups(), 1);
  await click(bar + ".tc-compose-toggle");
  await visible(".tc-composer");
  assert.equal(await popups(), 1);
  const escape = async () => {
    for (const type of ["keyDown", "keyUp"]) chat.webContents.sendInputEvent({ type, keyCode: "Escape" });
    await delay(120);
  };
  chat.focus();
  await escape();
  assert.equal(await popups(), 0);
  assert(await evaluate("document.activeElement.matches('.xterm-helper-textarea')"));
  console.log("PASS one popup at a time, Escape restores terminal focus");
  await evaluate(
    "document.querySelector('.terminal-instance.active .xterm').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:800,clientY:290}))",
  );
  await visible(".terminal-context-menu");
  assert(
    !(await evaluate("document.querySelector('.terminal-context-menu').textContent.includes('密码凭证')")),
  );
  await evaluate(
    "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))",
  );
  assert.equal(await evaluate("document.activeElement.textContent.trim()"), "搜索");
  await escape();
  assert(await evaluate("document.activeElement.matches('.xterm-helper-textarea')"));
  console.log("PASS keyboard menu navigation and no empty credentials");

  await input(target, "printf 'stage5_ready\\n'\r");
  await wait(() => evaluate("document.body.innerText.includes('stage5_ready')"), "command output");
  await click(bar + ".tc-history-toggle");
  await visible('.ch-entry [aria-label="命令操作"]');
  await click('.ch-entry [aria-label="命令操作"]');
  await visible(".tc-block-menu");
  const menu = await evaluate("document.querySelector('.tc-block-menu').innerText");
  assert.match(menu, /复制输出/);
  assert.doesNotMatch(menu, /^(复制命令|收藏命令|定位命令|填入终端)$/m);
  await escape();
  await click(bar + ".tc-history-toggle");
  await click('[aria-label="历史设置与排障"]');
  assert.equal(
    await evaluate("document.querySelectorAll('.ch-options [aria-label=排查当前屏幕]').length"),
    1,
  );
  await click(".ch-options [aria-label=排查当前屏幕]");
  await visible(".tc-preview");
  await escape();
  await wait(() => evaluate("!document.querySelector('.tc-preview')"), "cancel screen preview");
  assert.equal(requests.length, 0);
  console.log("PASS compact history menu, preview cancellation without AI");
  await evaluate(`window.sshFrames = []; window.stopWatch = window.electronAPI.onSshOutput(
    frame => window.sshFrames.push(frame.data), ${JSON.stringify(target.tabId)}); true`);
  const second = await connect({ kind: "local" });
  await input(target, "echo stage5_background\r");
  await wait(() => evaluate("window.sshFrames.join('').includes('stage5_background')"), "background output");
  await wait(
    () => evaluate("document.querySelector('.terminal-instance.active .xterm-rows')?.textContent.trim()"),
    "local shell",
  );
  await input(second, "echo local_only\r");
  await wait(
    () =>
      evaluate(
        "document.querySelector('.terminal-instance.active .xterm-rows').textContent.includes('local_only')",
      ),
    "local output",
  );
  assert(
    !(await evaluate(
      "document.querySelector('.terminal-instance.active .xterm-rows').textContent.includes('stage5_background')",
    )),
  );
  await evaluate("window.stopWatch()");
  console.log("PASS background SSH output retained, local and SSH isolated");
};
