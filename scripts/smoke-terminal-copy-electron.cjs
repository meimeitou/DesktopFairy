// DF_SMOKE_COPY=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs
const assert = require("node:assert/strict");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

module.exports = async ({ dir, chat, local, input, wait, evaluate }) => {
  const grid = ".terminal-instance.active .xterm-rows > div";
  const rows = () => evaluate(`Array.from(document.querySelectorAll('${grid}'),
    el => el.textContent.replaceAll('\u00a0', ' ').trimEnd())`);
  await wait(async () => (await rows()).some(Boolean), "local shell");
  await evaluate(`(() => {
    document.querySelector('.terminal-instance.active .xterm-helper-textarea').focus();
    navigator.clipboard.writeText = async text => { window.copied = text; };
  })()`);

  // Terminal applications can also copy via OSC 52, which carries UTF-8 bytes.
  const text = "中文复制，测试 😀\nsecond line";
  const payload = Buffer.from(text, "utf8").toString("base64");
  await input(local, `printf '\\033]52;c;${payload}\\007'\r`);
  await wait(() => evaluate("!!window.copied"), "OSC 52 copy");
  assert.equal(await evaluate("window.copied"), text);
  await evaluate("window.copied = null");

  // Like a TUI with focus reporting, redraw the status on focus loss.
  const file = join(dir, "focus.zsh");
  writeFileSync(file, String.raw`stty -echo -icanon min 1 time 0
printf '\033[?1004h'
for i in {001..180}; do echo Line-$i 测试; done
for tick in {001..200}; do
  printf '\rProgress %s' "$tick"
  if read -k 3 -t 0.07 msg && [[ $msg = $'\033[O' ]]; then echo '[inactive]'; fi
done
`);
  await input(local, `/bin/zsh -f '${file}'\r`);
  await wait(async () => (await rows()).includes("Line-180 测试"), "numbered rows");

  const debug = chat.webContents.debugger;
  const mouse = (type, point, buttons) => debug.sendCommand("Input.dispatchMouseEvent", {
    type, ...point, button: "left", buttons, clickCount: 1
  });
  const point = (selector, index, offset) => evaluate(`(() => {
    const r = document.querySelectorAll('${selector}')[${index}].getBoundingClientRect();
    return { x: Math.round(r.left + ${offset ?? "r.width / 2"}), y: Math.round(r.top + r.height / 2) };
  })()`);
  debug.attach();
  try {
    const before = await rows();
    const start = before.length - 6;
    const end = await point(grid, start + 2, 205);
    await mouse("mousePressed", await point(grid, start, 2), 1);
    await mouse("mouseMoved", end, 1);
    await mouse("mouseReleased", end, 0);
    await wait(() => evaluate("!!window.copied"), "copy on selection");
    const selected = await evaluate("window.copied");
    assert.equal(selected.split("\n")[1], before[start + 1]);
    await evaluate("window.copied = null");
    await delay(200); // Wait for the tooltip's position and animation to settle.
    const menu = await evaluate(`(() => {
      const el = document.querySelector('.terminal-selection-tooltip');
      const bounds = el.offsetParent.getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      const items = Array.from(el.querySelectorAll('button'), b => b.getBoundingClientRect());
      return {
        count: items.length,
        vertical: items.every((r, i) => r.left === items[0].left && (!i || r.top >= items[i - 1].bottom)),
        inside: rect.left >= bounds.left && rect.right <= bounds.right && rect.top >= bounds.top && rect.bottom <= bounds.bottom,
      };
    })()`);
    assert.deepEqual(menu, { count: 5, vertical: true, inside: true });
    const copy = await point('.terminal-selection-tooltip [title="复制到剪贴板"]', 0);
    await mouse("mouseMoved", copy, 0);
    await mouse("mousePressed", copy, 1);
    await mouse("mouseReleased", copy, 0);
    await wait(() => evaluate("!!window.copied"), "explicit copy");
    await delay(250); // Allow a focus report and redraw to round-trip through the PTY.
    assert.equal(await evaluate("window.copied"), selected);
    const after = await rows();
    assert.deepEqual(after.slice(0, -1), before.slice(0, -1));
    assert.match(after.at(-1), /^Progress /);
    assert.notEqual(after.at(-1), before.at(-1));
    assert(await evaluate("document.activeElement.matches('.xterm-helper-textarea')"));
    assert(await evaluate("!document.querySelector('.terminal-selection-tooltip')"));
    console.log("PASS copy preserves terminal focus, viewport and selected text");
  } finally {
    debug.detach();
  }
};
