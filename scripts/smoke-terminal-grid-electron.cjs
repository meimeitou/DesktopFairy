// DF_SMOKE_GRID=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");

module.exports = async ({ chat, local, wait, evaluate, connect, input, port, password }) => {
  const rows = () => evaluate(`Array.from(document.querySelectorAll('.terminal-instance.active .xterm-rows > div'),
    el => el.textContent.replaceAll('\u00a0',' ').trimEnd())`);
  const [w, h] = chat.getSize();
  await wait(async () => (await rows()).some(Boolean), "local shell");
  await input(local, "for i in {001..400}; do echo Line-$i 测试; done\r");
  await wait(async () => (await rows()).includes("Line-400 测试"), "local output");
  await delay(350);
  const debug = chat.webContents.debugger;
  debug.attach();
  try {
    const point = await evaluate(`(() => {
      const r = document.querySelector('.terminal-instance.active .xterm-screen').getBoundingClientRect();
      return {x: Math.round(r.x + 30), y: Math.round(r.y + 100)};
    })()`);
    await debug.sendCommand("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX: 0, deltaY: -670 });
  } finally {
    debug.detach();
  }
  await wait(async () => !(await rows()).includes("Line-400 测试"), "scrollback");
  await delay(180);
  const before = await rows();
  assert.match(before[0], /^Line-\d+ 测试$/);
  const ssh = await connect({
    kind: "quick",
    host: { id: "grid", name: "Grid", host: "127.0.0.1", port, user: "bash", authMethod: "password", password },
  });

  // Read the cursor at the bottom right (xterm) and compare it with stty (SSH PTY).
  const check = async label => {
    await delay(450);
    await input(ssh, "stty -echo -icanon; printf '\\0337\\033[999;999H\\033[6n\\0338'; " +
      "IFS= read -r -s -t 2 -d R pos; stty sane; printf '\\n" + label + " %s ' \"${pos:2}\"; stty size\r");
    const line = await wait(async () => (await rows()).find(row => row.startsWith(label + " ")), label);
    const [, screen, height, width] = line.split(" ");
    assert.equal(screen, height + ";" + width);
    assert.equal((await rows()).length, Number(height));
    console.log("PASS", label, width, height);
    return screen;
  };
  const small = await check("DuringConnection");
  for (let i = 0; i < 12; i++) {
    chat.setSize(w - 200 + i * 16, h - 130 + i * 10);
    await delay(30);
  }
  chat.setSize(w, h);
  const full = await check("RapidResize");
  assert.notEqual(small, full);
  const sidebar = () => evaluate("document.querySelector('.terminal-instance.active .tc-history-toggle').click()");
  await sidebar();
  assert.notEqual(await check("SidebarOpen"), full);
  await sidebar();
  assert.equal(await check("SidebarClosed"), full);

  await evaluate("document.querySelector('.workspace-create-tab').click()");
  await delay(500);
  assert.deepEqual(await rows(), before);
  console.log("PASS tab switch preserves scrollback");

  // Inline TUIs such as Codex clear both the screen and scrollback, then replay.
  chat.setSize(w - 150, h - 90);
  await delay(250);
  await input(local, "printf '\\033[H\\033[2J\\033[3J'; for i in {001..400}; do echo Line-$i 测试; done\r");
  await delay(500);
  assert.equal((await rows())[0], before[0]);
  console.log("PASS resize with full history replay");
};
