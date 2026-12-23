// DF_SMOKE_VIM=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs
const { writeFileSync, readFileSync } = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const assert = require("node:assert/strict");

module.exports = async ({ dir, chat, local, input, wait, evaluate }) => {
  const file = path.join(dir, "test-vim.txt");
  const lines = Array.from({ length: 120 }, (_, i) => "Line-" + String(i + 1).padStart(3, "0") + " 测试 Vim");
  writeFileSync(file, lines.join("\n") + "\n");
  const pty = require("../electron/ptyService.cjs").getOwnedSession(local.sessionId, chat.webContents).ptyProcess;
  const rows = () => evaluate(`Array.from(document.querySelectorAll('.terminal-instance.active .xterm-rows > div'),
    el => el.textContent.replaceAll('\u00a0',' ').trimEnd())`);
  async function check(name, edited = true) {
    // Let the resize debounce + Vim's SIGWINCH redraw settle before checking the final grid.
    await delay(450);
    const screen = await rows();
    if (process.env.DF_BLOCK_SHOTS)
      writeFileSync(path.join(process.env.DF_BLOCK_SHOTS, name + ".png"), (await chat.capturePage()).toPNG());
    assert(pty.cols > 30, name + ": xterm collapsed into the gutter");
    assert.equal(screen.length, pty.rows);
    assert.equal(screen[0], (edited ? "EDIT " : "") + lines[0]);
    assert.equal(screen.at(-3), lines[screen.length - 3]);
    if (edited) assert.match(screen.at(-1), /INSERT/);
    console.log("PASS Vim", name, pty.cols, pty.rows);
  }
  await wait(async () => (await rows()).some(Boolean), "local shell");
  await delay(350);
  const initial = pty.cols;
  await evaluate("document.querySelector('.terminal-instance.active .xterm-helper-textarea').focus()");
  await input(local, "/usr/bin/vim -Nu NONE -i NONE -n -c 'set ruler laststatus=2' '" + file + "'\r");
  await wait(() => evaluate("!!document.querySelector('.terminal-instance.active .tc-gutter[hidden]')"), "alternate screen");
  await check("open", false);
  assert.equal(pty.cols, initial);
  for (const type of ["keyDown", "char", "keyUp"]) chat.webContents.sendInputEvent({ type, keyCode: "i" });
  await wait(async () => (await rows()).at(-1)?.includes("INSERT"), "insert mode");
  await chat.webContents.insertText("EDIT ");
  await check("insert");
  const tools = () => evaluate("document.querySelector('[aria-label=终端侧栏]').click()");
  await tools();
  await check("sidebar-open");
  assert(pty.cols < initial);
  await tools();
  await check("sidebar-close");
  assert.equal(pty.cols, initial);
  const [w, h] = chat.getSize();
  chat.setSize(w - 270, h - 155);
  await check("shrink");
  assert(pty.cols < initial);
  chat.setSize(w, h);
  await check("restore");
  assert.equal(pty.cols, initial);

  const [x, y] = await evaluate(`(() => {
    const r = [...document.querySelectorAll('.workspace-split-resize')].find(el => el.offsetWidth).getBoundingClientRect();
    return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)];
  })()`);
  const debug = chat.webContents.debugger;
  debug.attach();
  try {
    const send = (type, px, buttons) => debug.sendCommand("Input.dispatchMouseEvent", {
      type, x: px, y, button: "left", buttons, clickCount: 1
    });
    await send("mousePressed", x, 1);
    await send("mouseMoved", x + 120, 1);
    await send("mouseReleased", x + 120, 0);
  } finally {
    debug.detach();
  }
  await check("split");
  const split = pty.cols;
  assert(split < initial);
  await input(local, "\x1b");
  await delay(150);
  await input(local, ":wq\r");
  await wait(() => evaluate("!!document.querySelector('.terminal-instance.active .tc-gutter:not([hidden])')"), "normal screen");
  await delay(350);
  assert.equal(pty.cols, split);
  assert.equal(readFileSync(file, "utf8"), "EDIT " + lines.join("\n") + "\n");
  console.log("PASS Vim save, shell restored", pty.cols, pty.rows);
};
