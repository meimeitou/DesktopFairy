// DF_AGENT_HANDOFF=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs
const { setTimeout: delay } = require("node:timers/promises");
const assert = require("node:assert/strict");
const { writeFileSync } = require("node:fs");
const path = require("node:path");

module.exports = async ({
  profile,
  connections,
  chat,
  evaluate,
  click,
  wait,
  has,
  requests,
  connect,
  input,
  writes,
  until,
  btn,
}) => {
  const shot = async (name) => {
    await delay(180);
    if (!process.env.DF_BLOCK_SHOTS) return;
    const rect = await evaluate(`(() => {
      const bounds = document.querySelector('.ssh-picker')?.getBoundingClientRect();
      if (!bounds) return;
      const menu = document.querySelector('.ssh-picker-agent-menu')?.getBoundingClientRect();
      const top = Math.min(bounds.top,menu?.top ?? bounds.top);
      const bottom = Math.max(bounds.bottom,menu?.bottom ?? bounds.bottom);
      return { x:Math.floor(bounds.left)-12, y:Math.floor(top)-12, width:Math.ceil(bounds.width)+24, height:Math.ceil(bottom-top)+24 };
    })()`);
    const capture = rect ? await chat.capturePage(rect) : await chat.capturePage();
    writeFileSync(path.join(process.env.DF_BLOCK_SHOTS, name + ".png"), capture.toPNG());
  };
  const topics = () => evaluate("window.electronAPI.invoke('chat:topics:list').then(r=>r.topics)");
  const id = (tab) =>
    evaluate(
      "import('/src/shared/terminalSessionRegistry.ts').then(m=>m.getTerminalSessionId(" +
        JSON.stringify(tab) +
        "))",
    );
  const state = (target) =>
    evaluate(
      "window.electronAPI.invoke('terminal:command:state'," +
        JSON.stringify({ ...target, includeRecent: true }) +
        ")",
    );
  const editor = ".chat-input-dock textarea";
  const setInput = async (value) => {
    await until(editor);
    await evaluate(
      `(()=>{const el=document.querySelector('${editor}'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(value)}); el.dispatchEvent(new Event('input',{bubbles:true}));})()`,
    );
    await delay(130);
  };
  const value = () => evaluate(`document.querySelector('${editor}')?.value`);
  const ref = ".chat-main-area > .conversation-reference";
  const source = 'button[title="查看来源"]';
  const back = 'button[title="返回原对话"]';
  const persisted = (topicId) =>
    evaluate(`window.electronAPI.invoke("chat:session:load","${topicId}").then(r => r.messages)`);
  const highlight = (messageId) =>
    wait(
      () =>
        evaluate(`[...document.querySelectorAll('[data-message-id]')].some(el =>
    el.dataset.messageId === "${messageId}" && !!el.querySelector(".msg-bubble")?.getAnimations().length)`),
      "message highlight " + messageId,
    );
  const desktop = '.msg-actions button[title="引用到智能体…"]';
  const terminal = '.msg-actions button[title="在终端继续…"]';
  const send = ".chat-input-dock .chat-send-btn";
  const pick = async (selector) => {
    await until(selector);
    await click(selector);
  };
  const open = async (t) =>
    evaluate(`import('/src/shared/hostWorkspace.ts').then(m=>m.openBoundHostSession('${t.tabId}','left'))`);
  const targetButton = (topic) => '.ref-picker [data-topic="' + topic + '"]';
  const agentButton = '.ref-picker [data-agent="personal-assistant"]';
  const menu = async () => {
    await until(".terminal-instance.active .tc-mark:not([hidden])");
    await evaluate(
      "Array.from(document.querySelectorAll('.terminal-instance.active .tc-mark:not([hidden])')).at(-1).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))",
    );
    await btn("引用到智能体…", ".tc-block-menu");
  };
  if (process.env.DF_RESTORE_REFERENCES) {
    await wait(
      () => evaluate("import('/src/shared/workspaceNav.ts').then(m=>m.getWorkspaceNav().chat.ready)"),
      "topics loaded",
    );
    const savedTopics = await topics();
    const first = savedTopics.find((t) => !t.terminalTabId && t.agentId === "personal-assistant");
    const result = (await persisted(first.id)).find((m) => m.reference?.source?.kind === "message").reference
      .source;
    await evaluate(`import('/src/shared/workspaceNav.ts').then(m=>m.selectChatTopic('${first.id}'))`);
    await until(".reference-history button[disabled]");
    await pick(".reference-history " + source);
    await highlight(result.messageId);
    await until(back);
    assert.equal(connections(), 0);
    await shot("restored");
    console.log("PASS cold restart restores result and disables stale command without reopening SSH");
    await evaluate(
      `window.electronAPI.invoke('chat:topics:delete','${first.id}').then(()=>window.dispatchEvent(new CustomEvent('chat:topics-changed')))`,
    );
    await until('.reference-history button[title="原对话已失效"]');
    assert.equal(await evaluate(`!!document.querySelector('${back}')`), false);
    assert.match(
      await evaluate("document.querySelector('.reference-history pre').textContent"),
      /诊断样例回复1/,
    );
    assert.equal(requests.length, 0);
    assert.equal(connections(), 0);
    assert.equal(writes(), 0);
    await shot("deleted");
    console.log("PASS deleted source disables return and keeps snapshot");
    return;
  }
  await pick('[aria-label="连接主机"]');
  const trigger = ".ssh-picker-agent-trigger";
  const options = ".ssh-picker-agent-menu [role=option]";
  const searchFocused = () => evaluate("document.activeElement.matches('.ssh-picker-search')");
  const selected = () => evaluate("document.querySelector('.ssh-picker-agent-trigger')?.textContent");
  const key = async (keyCode, modifiers = []) => {
    for (const type of ["keyDown", "keyUp"]) chat.webContents.sendInputEvent({ type, keyCode, modifiers });
    await delay(100);
  };
  async function mouse(selector, index = 0, moveOnly = false) {
    const point = await evaluate(`(() => {
      const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
      const r = el.getBoundingClientRect();
      const x = Math.round(r.x+r.width/2), y = Math.round(r.y+r.height/2);
      return {x, y, visible: el.contains(document.elementFromPoint(x,y))};
    })()`);
    assert.ok(point.visible, "covered " + selector);
    for (const type of moveOnly ? ["mouseMove"] : ["mouseMove", "mouseDown", "mouseUp"]) {
      chat.webContents.sendInputEvent({ type, x: point.x, y: point.y, button: "left", clickCount: 1 });
    }
    await delay(180);
  }
  await until(trigger);
  await wait(searchFocused, "initial search focus");
  assert.equal(await selected(), "测试助手");
  await shot("default-agent");
  chat.webContents.insertText("Ali");
  await wait(() => evaluate("document.querySelector('.ssh-picker-search').value === 'Ali'"), "host filter");
  await key("Tab", ["shift"]);
  await key("Enter");
  await until(options);
  await key("Down");
  await key("Enter");
  await wait(async () => (await selected()) === "运维助手" && (await searchFocused()), "keyboard selection");
  await mouse(trigger);
  await until(options);
  await wait(
    () => evaluate("!!document.activeElement.closest('.ssh-picker-agent-menu')"),
    "menu keyboard focus",
  );
  await key("Up");
  await key("Escape");
  await wait(searchFocused, "escape back to search");
  assert.equal(await selected(), "运维助手");
  assert.equal(await evaluate("document.querySelector('.ssh-picker-search').value"), "Ali");
  await evaluate("document.querySelector('.ssh-picker-search').select()");
  await key("Backspace");
  await wait(() => evaluate("document.querySelector('.ssh-picker-search').value === ''"), "clear filter");
  assert.ok(!(await topics()).some((t) => t.terminalTabId));
  console.log("PASS keyboard, Escape, focus restoration and no implicit connection");
  await mouse(trigger);
  await until(options);
  await mouse(options, 0);
  await wait(async () => (await selected()) === "测试助手" && (await searchFocused()), "reset agent");
  await mouse(trigger);
  await until(options);
  await mouse(options, 1, true);
  await shot("agent-menu");
  const layout = await evaluate(`(() => {
    const menu = document.querySelector('.ssh-picker-agent-menu');
    const items = menu.querySelectorAll('[role="option"]');
    const selected = items[0];
    const lastName = items[items.length - 1].querySelector('.ssh-picker-agent-label > span:last-child');
    return {
      checkedColor: getComputedStyle(selected).color,
      normalColor: getComputedStyle(items[2]).color,
      checkedBackground: getComputedStyle(selected).backgroundColor,
      menuWidth: menu.offsetWidth,
      triggerWidth: document.querySelector('.ssh-picker-agent-trigger').offsetWidth,
      longNameFits: lastName.getBoundingClientRect().right < menu.getBoundingClientRect().right - 20,
    };
  })()`);
  assert.equal(layout.checkedColor, layout.normalColor);
  assert.equal(layout.checkedBackground, "rgba(0, 0, 0, 0)");
  assert.equal(layout.menuWidth, layout.triggerWidth);
  assert.ok(layout.longNameFits, JSON.stringify(layout));
  assert.equal(
    await evaluate("document.querySelector('.ssh-picker-agent-menu [data-state=checked]')?.textContent"),
    "测试助手",
  );
  await mouse(options, 1);
  await wait(async () => (await selected()) === "运维助手" && (await searchFocused()), "mouse selection");
  await shot("choose");
  await click('.ssh-picker [data-idx="1"]');
  const topic = await wait(async () => (await topics()).find((t) => t.terminalTabId), "bound topic");
  assert.equal(topic.agentId, "ops");
  assert.equal(
    await evaluate(
      "import('/src/shared/settingsStore.ts').then(m=>m.getSettingsSnapshot().activeChatAgentId)",
    ),
    "personal-assistant",
  );
  const target = { tabId: topic.terminalTabId, sessionId: await wait(() => id(topic.terminalTabId), "SSH") };
  await wait(async () => (await state(target)).activity === "ready", "ready");
  await input(target, "printf 'DF_EVIDENCE token=MASK_THIS\\n'\r");
  await wait(async () => (await state(target)).latest?.exitCode === 0, "manual command");
  const before = writes();
  // Avoid changing the user's system clipboard when xterm copies on selection.
  const row = await wait(
    () =>
      evaluate(`(()=>{
    const node=[...document.querySelectorAll('.terminal-instance.active .xterm-rows > div')].find(d=>d.textContent.startsWith('DF_EVIDENCE'));
    if (!node) return null;
    navigator.clipboard.writeText=async()=>{};
    const r=node.getBoundingClientRect();
    return {x:Math.round(r.left+1), y:Math.round(r.top+r.height/2)};
  })()`),
    "rendered SSH output",
  );
  for (const [type, offset] of [
    ["mouseMove", 0],
    ["mouseDown", 0],
    ["mouseMove", 160],
    ["mouseUp", 160],
  ]) {
    chat.webContents.sendInputEvent({
      type,
      x: row.x + offset,
      y: row.y,
      button: "left",
      clickCount: 1,
      modifiers: type === "mouseMove" && offset ? ["leftButtonDown"] : [],
    });
    await delay(50);
  }
  await until(".terminal-selection-tooltip");
  await btn("引用到智能体…", ".terminal-selection-tooltip");
  await until(agentButton);
  await click(".ref-picker header button");
  assert.equal(requests.length, 0);
  console.log("PASS xterm selection and cancel");
  await menu();
  await until(agentButton);
  await shot("to-desktop");
  await click(agentButton);
  await until(ref);
  const first = (await topics()).find((t) => !t.terminalTabId && t.agentId === "personal-assistant");
  const evidence = await evaluate("document.querySelector('.conversation-reference pre').textContent");
  assert.match(evidence, /DF_EVIDENCE/);
  assert.doesNotMatch(evidence, /MASK_THIS/);
  assert.equal(requests.length, 0);
  assert.equal(writes(), before);
  await setInput("整理这次检查结果");
  await shot("desktop");
  await click(send);
  await until(terminal);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, "fixture");
  assert(!requests[0].tools?.some((t) => t.function.name === "Terminal"));
  assert.match(JSON.stringify(requests[0].messages), /DF_EVIDENCE/);
  assert.doesNotMatch(JSON.stringify(requests[0].messages), /MASK_THIS/);
  console.log("PASS command to desktop, redaction, explicit send and no terminal tool");
  const saved = await wait(async () => (await persisted(first.id)).find((m) => m.reference), "saved command");
  assert.equal(saved.content, "整理这次检查结果");
  assert.equal(saved.reference.source.kind, "command");
  assert.equal(saved.reference.context.exitCode, 0);
  assert.equal(saved.reference.context.host.includes("Alias"), true);
  assert.doesNotMatch(JSON.stringify(requests[0].messages), new RegExp(target.sessionId));
  const original = (await persisted(first.id)).findLast((m) => m.role === "assistant");
  await pick(".reference-history summary");
  await shot("sent-command");
  await pick(".reference-history " + source);
  await wait(
    () => evaluate("!!document.querySelector('.terminal-instance.active .tc-mark:not([hidden])')"),
    "source command",
  );
  assert.equal(writes(), before);
  console.log("PASS persisted command snapshot, original terminal navigation, no extra input");
  const sibling = await connect({ kind: "host", hostId: "alias" });
  await wait(async () => (await state(sibling)).activity === "ready", "sibling");
  await open(target);
  await wait(() => has("运维助手"), "ops");
  await setInput("DF_KEEP_MY_DRAFT");
  const selectDesktop = () =>
    evaluate(`import('/src/shared/workspaceNav.ts').then(m=>m.selectChatTopic('${first.id}'))`);
  await selectDesktop();
  await pick(terminal);
  await until(targetButton(topic.id));
  assert.match(
    await evaluate("document.querySelector(" + JSON.stringify(targetButton(topic.id)) + ").textContent"),
    /标签 1/,
  );
  await shot("to-terminal");
  await click(targetButton(topic.id));
  await until(ref);
  assert.equal(await value(), "DF_KEEP_MY_DRAFT");
  assert.equal(requests.length, 1);
  assert.equal(writes(), before);
  assert.equal(
    await evaluate("document.querySelectorAll('.chat-main-area > .conversation-reference').length"),
    1,
  );
  await shot("ssh");
  await pick(ref + " " + source);
  await highlight(original.id);
  assert.equal(requests.length, 1);
  await setInput("DF_RETURN_DRAFT");
  await pick(terminal);
  await pick(targetButton(topic.id));
  await btn("替换");
  await wait(async () => (await value()) === "DF_KEEP_MY_DRAFT", "preserved prompt on replace");
  assert.equal(requests.length, 1);
  assert.equal(writes(), before);
  console.log("PASS replacement requires confirmation and preserves text");
  await setInput("在当前终端执行 printf DF_CHECK");
  await click(send);
  await until(desktop);
  assert.equal(requests[1].model, "ops-model");
  assert.match(JSON.stringify(requests[1].messages), /诊断样例回复1/);
  assert.match(JSON.stringify(requests[1].messages), /DF_OPS_ONLY/);
  assert.equal((await state(target)).recent.filter((r) => r.source === "agent").length, 1);
  assert.equal((await state(sibling)).recent.length, 0);
  console.log("PASS desktop to specific SSH session, preserved draft, exact agent and tool target");
  const resultTurn = await wait(
    async () => (await persisted(topic.id)).find((m) => m.referenceTurn?.resultMessageId),
    "saved completed turn",
  );
  assert.equal(resultTurn.reference.source.topicId, first.id);
  assert.equal(resultTurn.reference.source.messageId, original.id);
  const resultId = resultTurn.referenceTurn.resultMessageId;
  const resultCount = requests.length;
  const resultWrites = writes();
  await until(back);
  await shot("return-action");
  await pick(back);
  await until(ref);
  assert.equal(await value(), "DF_RETURN_DRAFT");
  await shot("returned");
  await pick(ref + " " + source);
  await highlight(resultId);
  await pick(".reference-history " + source);
  await highlight(original.id);
  assert.equal(requests.length, resultCount);
  assert.equal(writes(), resultWrites);
  await setInput("基于结果整理报告");
  await click(send);
  await wait(
    async () =>
      requests.length === resultCount + 1 &&
      (await evaluate("document.querySelectorAll('.reference-history').length===2")),
    "return submitted",
  );
  const roundtrip = await wait(
    async () => (await persisted(first.id)).find((m) => m.reference?.source?.messageId === resultId),
    "persisted return",
  );
  assert.equal(roundtrip.reference.source.topicId, topic.id);
  assert.equal(roundtrip.referenceTurn, undefined);
  assert.equal(roundtrip.content, "基于结果整理报告");
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), new RegExp(resultId));
  console.log(
    "PASS desktop to terminal to original desktop, exact highlights, saved return, zero side effects",
  );
  if (process.env.DF_BLOCK_SHOTS) {
    require("node:fs").cpSync(
      path.join(profile, "pi-chat"),
      path.join(process.env.DF_BLOCK_SHOTS, "saved-chat"),
      { recursive: true },
    );
  }
  await open(target);
  await pick(desktop);
  await pick(targetButton(first.id));
  await until(ref);
  await click('[aria-label="移除引用"]');
  await wait(
    async () =>
      (await value()) === "" &&
      (await evaluate("!document.querySelector('.chat-main-area > .conversation-reference')")),
    "remove reference",
  );
  console.log("PASS return to existing conversation and remove draft");
  const count = requests.length;
  await pick(terminal);
  await pick(".ref-new");
  await until(".ref-connect " + trigger);
  assert.equal(await selected(), "测试助手");
  await mouse(trigger);
  await until(options);
  await shot("handoff-menu");
  await mouse(options, 3);
  await wait(searchFocused, "handoff search focus");
  assert.ok(
    await evaluate(`(() => {
    const el=document.querySelector('.ssh-picker-agent-trigger .ssh-picker-agent-label > span:last-child');
    return el.scrollWidth>el.clientWidth && getComputedStyle(el).textOverflow==='ellipsis';
  })()`),
  );
  await mouse(trigger);
  await until(options);
  await mouse(options, 0);
  await wait(searchFocused, "handoff reset");
  await shot("handoff-agent");
  await pick('.ref-connect .ssh-picker [data-idx="0"]');
  await until(ref);
  const local = (await topics()).find(
    (t) => t.terminalTabId && t.terminalTabId !== target.tabId && t.terminalTabId !== sibling.tabId,
  );
  assert.equal(local.agentId, first.agentId);
  assert.equal(requests.length, count);
  await shot("local");
  console.log("PASS new local terminal uses source agent without automatic submission");
  await selectDesktop();
  await pick(terminal);
  await pick(targetButton(topic.id));
  await until(ref);
  await input(target, "echo draft");
  await wait(async () => (await state(target)).activity === "editing", "terminal editing");
  await click(send);
  await delay(400);
  assert.equal(requests.length, count);
  await until(ref);
  assert.equal((await state(target)).activity, "editing");
  await input(target, "\x03");
  await wait(async () => (await state(target)).activity === "ready", "terminal restored");
  console.log("PASS typed terminal input blocks reference submission");
  const live = require("../electron/sshService.cjs").getOwnedSession(target.sessionId, chat.webContents);
  live.conn.destroy();
  await until(ref + " p");
  await click(send);
  await delay(400);
  assert.equal(requests.length, count);
  await until(ref);
  console.log("PASS interrupted destination cannot submit stale draft");
};
