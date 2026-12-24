// DF_COMMAND_HISTORY=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const delay = require("node:timers/promises").setTimeout;

module.exports = async ({
  profile,
  chat,
  port,
  password,
  connect,
  input,
  evaluate,
  click,
  wait,
  has,
  requests,
  until,
  btn,
  press,
  field,
}) => {
  const ssh = async (user) =>
    connect({
      kind: "quick",
      host: { id: user, name: user, host: "127.0.0.1", port, user, authMethod: "password", password },
    });
  const first = await ssh("zsh");
  const call = (t, op, p = {}) =>
    evaluate(
      "window.electronAPI.invoke('terminal:command:" +
        op +
        "'," +
        JSON.stringify({ sessionId: t.sessionId, tabId: t.tabId, ...p }) +
        ")",
    );
  const state = (t) => call(t, "state", { includeRecent: true });
  const ready = (t) => wait(async () => (await state(t)).activity === "ready", "ready");
  const send = async (t, cmd) => {
    const old = (await state(t)).latest?.commandId;
    await input(t, cmd + "\r");
    await wait(async () => {
      const s = await state(t);
      return s.latest && s.latest.commandId !== old && s.activity === "ready";
    }, cmd);
  };
  const shot = async (name) => {
    if (process.env.DF_BLOCK_SHOTS)
      fs.writeFileSync(
        path.join(process.env.DF_BLOCK_SHOTS, name + ".png"),
        (await chat.capturePage()).toPNG(),
      );
  };
  const bar = ".terminal-instance.active .terminal-command-bar";
  const panel = ".terminal-instance.active .terminal-tools .ch-panel";
  const toggle = bar + " .tc-history-toggle";
  const count = (n) =>
    wait(() => evaluate("document.querySelectorAll('" + panel + " .ch-entry').length===" + n), "rows " + n);
  const key = async (keyCode, modifiers = []) => {
    for (const type of ["keyDown", "keyUp"]) chat.webContents.sendInputEvent({ type, keyCode, modifiers });
    await delay(120);
  };
  await ready(first);
  const quick = ".terminal-quick-list";
  const mouse = async (target, button) => {
    const position = await evaluate(`(() => {
      const r = document.querySelector(${JSON.stringify(target)}).getBoundingClientRect();
      return {x: Math.round(r.x + r.width * ${button === "right" ? 0.98 : 0.5}),
        y: Math.round(r.y + r.height * ${button === "right" ? 0.96 : 0.5})};
    })()`);
    chat.webContents.sendInputEvent({ type: "mouseMove", ...position });
    if (button) {
      for (const type of ["mouseDown", "mouseUp"]) {
        chat.webContents.sendInputEvent({ type, ...position, button, clickCount: 1 });
      }
    }
  };
  const openQuick = async () => {
    chat.focus();
    await delay(400); // Let the active pane finish fitting before clicking near its edge.
    await mouse(".terminal-instance.active .xterm-screen", "right");
    await until(".terminal-quick > button");
    await delay(180);
    await mouse(".terminal-quick > button");
    await until(quick + " button");
    await delay(100);
    const bounds = await evaluate(`(() => {
      const r = document.querySelector('.terminal-quick-list').getBoundingClientRect();
      return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
    })()`);
    assert(bounds, "quick commands fit within the window");
    return evaluate("document.querySelector('.terminal-quick-list').innerText");
  };
  const db = path.join(profile, "terminal-commands.db");
  const snapshot = process.env.DF_COMMAND_SNAPSHOT;
  if (snapshot && process.env.DF_COMMAND_HISTORY === "restore") {
    fs.copyFileSync(snapshot, db, fs.constants.COPYFILE_EXCL);
    await click(toggle);
    await until(panel);
    await field("命令范围", "all");
    await count(3);
    assert(await has("alpha_test"));
    await press("收藏", panel + " .ch-head");
    await count(1);
    await wait(() => has("常用检查"), "restored favorite");
    assert((await call(first, "library", { action: "list" })).enabled);
    console.log("PASS encrypted history and favorite after Electron restart");
    return;
  }
  await send(first, "echo memory_only");
  assert(!fs.existsSync(db));
  chat.focus();
  await evaluate("document.querySelector('.terminal-instance.active .xterm textarea').focus()");
  await key("h", ["meta", "shift"]);
  await until(panel);
  await count(1);
  await click(panel + " [aria-label=历史设置与排障]");
  await press("开启本地历史", panel);
  await press("开启保存", panel);
  await wait(
    async () => fs.existsSync(db) && (await evaluate("!!document.querySelector('" + panel + " .ch-main')")),
    "db enabled",
  );
  await key("Escape");
  await send(first, "echo alpha_test hello");
  await send(first, "echo alpha_test hello");
  await send(first, "false");
  const mark = '.terminal-instance.active .tc-mark[data-source="user"][data-status="failed"]:not([hidden])';
  await until(mark);
  await evaluate(
    "document.querySelector(" +
      JSON.stringify(mark) +
      ").dispatchEvent(new MouseEvent('contextmenu',{clientX:650,clientY:125,bubbles:true,cancelable:true}))",
  );
  await btn("收藏命令", ".tc-block-menu");
  await until(panel + " form textarea");
  assert.equal(await evaluate("document.querySelector('.ch-panel form textarea').value"), "false");
  await field("收藏名称", "失败命令");
  await press("收藏", panel + " form");
  await count(3);
  await press("收藏", panel + " .ch-head");
  await count(1);
  await click(panel + " [title=编辑收藏]");
  await field("收藏名称", "已改名");
  await field("收藏范围", "global");
  await press("保存", panel + " form");
  await wait(() => has("已改名"), "edit favorite");
  await click(panel + " [title=取消收藏]");
  await press("取消收藏", panel + " .ch-confirm");
  await wait(() => has("点击命令旁"), "unstar");
  await key("Escape");
  console.log("PASS block context menu favorite, rename, change scope and remove");
  await send(first, "echo token=fake_credential");
  await click(toggle);
  await count(4);
  await evaluate(
    "Object.defineProperty(navigator.clipboard,'writeText',{value:async value=>{window.copied=value}});true",
  );
  await evaluate("document.querySelector('.ch-search input').focus()");
  await key("Down");
  await key("c", ["meta"]);
  assert.equal(await evaluate("window.copied"), "false");
  await key("Down");
  await key("c", ["meta"]);
  assert.equal(await evaluate("window.copied"), "echo alpha_test hello");
  console.log("PASS arrow keys and Command+C");
  await shot("list");
  await evaluate(`document.querySelector("${panel} .ch-entry:nth-child(2)").dispatchEvent(new MouseEvent('contextmenu',{clientX:1100,clientY:240,bubbles:true,cancelable:true}))`);
  await until('[aria-label="命令快捷操作"]');
  await shot("context");
  assert(await has("解释命令"));
  assert(await has("加入排障"));
  await press("复制命令", '[aria-label="命令快捷操作"]');
  await wait(() => evaluate("window.copied==='false'"),"context copy");
  console.log("PASS command sidebar context menu, copy, explain and diagnosis available");
  await field("搜索命令", "hello ALPHA");
  await count(1);
  assert(await has("2 次"));
  await click(panel + " [title=收藏命令]");
  await field("收藏名称", "常用检查");
  await field("收藏命令内容", "echo favorite_hello");
  await press("收藏", panel + " form");
  await wait(() => evaluate("!document.querySelector('.ch-panel form')"), "favorite created");
  await field("搜索命令", "");
  await press("收藏", panel + " .ch-head");
  await count(1);
  await wait(() => has("常用检查"), "favorite");
  await shot("favorites");
  const before = await state(first);
  await evaluate("document.querySelector('.ch-search input').focus()");
  await key("Return");
  await wait(async () => (await state(first)).activity === "editing", "fill");
  assert.equal((await state(first)).recent.length, before.recent.length);
  await assert.rejects(
    call(first, "insert", { commandId: before.recent[2].commandId, epoch: (await state(first)).epoch }),
  );
  await input(first, "\r");
  await ready(first);
  await wait(async () => (await state(first)).recent.length === before.recent.length + 1, "manual enter");
  const latest = await state(first);
  assert.equal(
    (await call(first, "read", { commandId: latest.latest.commandId, field: "command" })).text,
    "echo favorite_hello",
  );
  console.log(
    "PASS keyboard, dedup, multi-keyword search, favorite, fill without Enter, guard while editing",
  );
  const raw = fs.readFileSync(db);
  assert(!raw.includes("alpha_test") && !raw.includes("favorite_hello") && !raw.includes("fake_credential"));
  const Database = require("better-sqlite3");
  const reopened = new Database(db);
  const records = await require("../electron/terminalCommandStore.cjs")
    .createStore(reopened, require("electron").safeStorage)
    .list();
  assert.equal(records.length, 4);
  assert(
    records.every(
      (r) => !r.command.includes("fake_credential") && !r.command.includes("memory_only") && !r.output,
    ),
  );
  reopened.close();
  if (snapshot) fs.copyFileSync(db, snapshot, fs.constants.COPYFILE_EXCL);
  console.log("PASS encrypted database reopened, no prior commands, output or token");
  const commands = await openQuick();
  assert.match(commands, /常用检查/);
  assert.equal(commands.match(/favorite_hello/g)?.length, 1);
  assert.match(commands, /alpha_test/);
  assert.doesNotMatch(commands, /fake_credential/);
  await shot("quick");
  await mouse(quick + ' [title="echo favorite_hello"]', "left");
  await wait(async () => (await state(first)).activity === "editing", "quick fill");
  assert.equal((await state(first)).latest.commandId, latest.latest.commandId);
  assert(await evaluate("document.activeElement.matches('.xterm-helper-textarea')"));
  await input(first, "\x03");
  await ready(first);
  console.log("PASS terminal right-click, deduplication, fill without Enter and focus restored");
  const other = await ssh("bash");
  await assert.rejects(call({ ...first, tabId: other.tabId }, "library", { action: "list" }));
  await ready(other);
  assert.doesNotMatch(await openQuick(), /favorite_hello|alpha_test/);
  await mouse(quick + " button:last-child", "left");
  await until(panel);
  await wait(() => has("暂无记录"), "isolated");
  await field("命令范围", "all");
  await count(3);
  await field("搜索命令", "alpha");
  await count(1);
  await click(panel + " .ch-main");
  await until(".ch-confirm");
  await shot("cross");
  assert.equal((await state(other)).activity, "ready");
  await press("确认填入", panel);
  await wait(async () => (await state(other)).activity === "editing", "cross fill");
  await input(other, "\x03");
  await ready(other);
  await click(toggle);
  await until(panel);
  assert.equal(await evaluate("document.querySelector('.terminal-instance.active .ch-search input').value"), "alpha");
  await field("搜索命令", "");
  await field("命令范围", "all");
  await count(3);
  await click(panel + " [title=删除历史]");
  await press("删除", panel);
  await count(2);
  await click(panel + " [aria-label=历史设置与排障]");
  await press("清空历史", panel);
  await press("清空历史", panel + " .ch-confirm");
  await wait(() => has("暂无记录"), "empty");
  await press("收藏", panel + " .ch-head");
  await count(1);
  await click(panel + " [title=取消收藏]");
  await press("取消收藏", panel + " .ch-confirm");
  await wait(() => has("点击命令旁"), "unstar");
  await key("Escape");
  await send(other, "echo bash_complete");
  const check = await call(other, "library", { action: "list", query: "bash_complete" });
  assert.equal(check.rows[0].blocked, false);
  await send(other, "echo bash_partial | cat");
  const partial = await call(other, "library", { action: "list", query: "bash_partial" });
  assert(partial.rows[0].blocked);
  assert(!partial.rows[0].id);
  console.log("PASS bash exact single command, partial pipeline blocked");
  const local = await connect({ kind: "local" });
  await ready(local);
  await send(local, "echo local_quick");
  await call(local, "library", { action: "favorite", name: "全局检查", command: "echo global_check", global: true });
  const localMenu = await openQuick();
  assert.match(localMenu, /echo local_quick/);
  assert.match(localMenu, /全局检查/);
  await key("Escape");
  assert(await evaluate("document.activeElement.matches('.xterm-helper-textarea')"));
  await openQuick();
  await mouse(quick + ' [title="echo local_quick"]', "left");
  await wait(async () => (await state(local)).activity === "editing", "local quick fill");
  await openQuick();
  await mouse(quick + ' [title="echo global_check"]', "left");
  await wait(() => evaluate("!document.querySelector('.terminal-quick')"), "guard while editing");
  assert.equal((await state(local)).activity, "editing");
  await input(local, "\r");
  await ready(local);
  const result = await state(local);
  assert.equal((await call(local, "read", { commandId: result.latest.commandId, field: "command" })).text,
    "echo local_quick");
  await ready(local);
  console.log("PASS local recent command, no auto-execute");
  assert.equal(requests.length, 0);
  console.log(
    "PASS host isolation, cross-host confirmation, delete, clear, favorites preserved, no AI requests",
  );
};
