// DF_SMOKE_SIDEBAR=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");

module.exports = async ({
  dir,
  chat,
  local,
  input,
  wait,
  evaluate,
  click,
  until,
  requests,
  connect,
  port,
  password,
  field,
  press,
}) => {
  const shot = async (name) => {
    await delay(350);
    if (process.env.DF_BLOCK_SHOTS)
      fs.writeFileSync(
        path.join(process.env.DF_BLOCK_SHOTS, name + ".png"),
        (await chat.capturePage()).toPNG(),
      );
  };
  const key = async keyCode => {
    for (const type of ["keyDown", "keyUp"]) chat.webContents.sendInputEvent({ type, keyCode });
    await delay(90);
  };
  const search = async (label, text) => {
    chat.focus();
    const selector = ".terminal-instance.active input[aria-label=" + label + "]";
    const point = await evaluate(`(() => {
      const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`);
    for (const type of ["mouseMove", "mouseDown", "mouseUp"]) {
      chat.webContents.sendInputEvent({ type, ...point, button: "left", clickCount: 1 });
    }
    await wait(() => evaluate(`document.activeElement.matches(${JSON.stringify(selector)})`), "focus path input");
    await field(label, text);
  };
  const options = ".terminal-instance.active .sf-path-options";
  const top = '[aria-label="终端侧栏"]';
  const term = ".terminal-instance.active ";
  const tools = term + ".terminal-tools";
  const files = term + ".local-files";
  // The session toolbar also uses .terminal-command-bar. Only the status bar has a live region.
  const statusBar = ".terminal-command-bar:has(> span[aria-live])";
  const pathAt = async (p) =>
    wait(
      () =>
        evaluate(
          "document.querySelector('.terminal-instance.active [aria-label=本机目录]')?.value === " +
            JSON.stringify(p),
        ),
      "directory " + p,
    );
  const fixture = path.join(dir, "workspace");
  fs.mkdirSync(fixture);
  const child = path.join(fixture, "中文 %20");
  for (const name of ["api", "docs", "scripts", "web", "中文 %20"]) fs.mkdirSync(path.join(fixture, name));
  for (const name of ["README.md", "package.json", "vite.config.ts", ".env"])
    fs.writeFileSync(path.join(fixture, name), "test");
  const cwd = async (p) => input(local, "cd '" + p + "'\r");
  const query = (target, extra) =>
    evaluate(
      "window.electronAPI.invoke('terminal:local-files:list'," +
        JSON.stringify({ ...target, ...extra }) +
        ")",
    );
  await until(top + ":enabled");
  await assert.rejects(query(local, { tabId: "wrong" }));
  await assert.rejects(query(local, { dir: "relative" }));
  await wait(
    () =>
      evaluate(
        `document.querySelector('.terminal-instance.active ${statusBar}')?.innerText.includes('命令识别已启用')`,
      ),
    "shell",
  );
  await cwd(fixture);
  const real = fs.realpathSync(fixture);
  await wait(
    async () => (await query(local, {})).folder === fixture || (await query(local, {})).folder === real,
    "local cwd",
  );
  const start = (await query(local, {})).folder;
  await click(top);
  await until(files);
  await pathAt(start);
  await until(files + " .sf-name[title='README.md']");
  assert.equal(await evaluate("document.querySelectorAll('.terminal-tools nav [data-page]').length"), 2);
  assert(!(await evaluate("!!document.querySelector('[title=取消拆分], [title=左右拆分]')")));
  await shot("local");
  await search("本机目录", "ME.m");
  await until(options + " [role=option]");
  assert.equal(await evaluate("document.querySelector('.sf-path-options').innerText"), "README.md");
  await key("Escape");
  await pathAt(start);
  assert(!await evaluate("!!document.querySelector('.sf-path-options')"));
  await search("本机目录", start + "/中");
  await key("Down");
  await key("Tab");
  await pathAt(start + "/中文 %20/");
  await key("Escape");
  await pathAt(start);
  console.log("PASS local path completion, Chinese, spaces and Escape");
  await click(files + " [title=显示隐藏文件]");
  await until(files + " [title='.env']");
  console.log("PASS top toggle, local listing, hidden files, ownership checks");
  await cwd(child);
  await pathAt(start + "/中文 %20");
  await click(files + " [title=上级目录]");
  await pathAt(start);
  await cwd(path.join(fixture, "docs"));
  await wait(async () => (await query(local, {})).folder === start + "/docs", "next directory");
  await delay(150);
  await pathAt(start);
  await click(files + " [aria-label=跟随终端目录]");
  await pathAt(start + "/docs");
  await cwd(fixture);
  await pathAt(start);
  console.log("PASS cd follows raw path without double decoding, manual browsing pauses and resumes");
  const file = files + " [title='README.md']";
  const { shell } = require("electron");
  const { openPath, showItemInFolder } = shell;
  let opened, revealed;
  try {
    shell.openPath = async (f) => {
      opened = f;
      return "";
    };
    shell.showItemInFolder = (f) => {
      revealed = f;
    };
    await evaluate(
      `document.querySelector(${JSON.stringify(file)}).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`,
    );
    await wait(() => opened, "open");
    assert.equal(opened, start + "/README.md");
    const menu = async (label) => {
      await evaluate(
        `document.querySelector(${JSON.stringify(file)}).dispatchEvent(new MouseEvent('contextmenu',{clientX:970,clientY:220,bubbles:true,cancelable:true}))`,
      );
      await until(".sf-context");
      await evaluate(
        `Array.from(document.querySelectorAll('.sf-context button')).find(b=>b.innerText.trim()==='${label}').click()`,
      );
    };
    await menu("在 Finder 中显示");
    await wait(() => revealed, "reveal");
    opened = undefined;
    await search("本机目录", "read");
    await shot("search-local");
    await press("README.md", options);
    await wait(() => opened, "open local result");
    assert.equal(opened, revealed);
    await menu("引用到聊天");
    await until(".diagnosis-draft");
    assert.equal(requests.length, 0);
    await shot("reference");
    await click(".diagnosis-draft button");
  } finally {
    shell.openPath = openPath;
    shell.showItemInFolder = showItemInFolder;
  }
  console.log("PASS local open and Finder paths, chat draft without request");
  await click(term + ".tc-history-toggle");
  await until(tools + " .ch-search");
  await field("搜索命令", "cd");
  await click(top);
  await wait(() => evaluate("!document.querySelector('.terminal-tools')"), "closed");
  await click(top);
  await until(tools + " .ch-search");
  assert.equal(await evaluate("document.querySelector('.ch-search input').value"), "cd");
  await click(term + "[aria-label=本机文件]");
  await pathAt(start);
  await evaluate("document.querySelector('.terminal-instance.active .xterm textarea').focus()");
  await input(local, "echo SIDEBAR_OK\r");
  await wait(
    () =>
      evaluate(
        "document.querySelector('.terminal-instance.active .xterm-rows').textContent.includes('SIDEBAR_OK')",
      ),
    "live shell",
  );
  await until(tools);
  console.log("PASS history search restored, focused shell remains live with sidebar open");
  const [w, h] = chat.getSize();
  chat.setSize(930, h);
  await delay(500);
  await shot("narrow");
  assert(
    await evaluate(`(() => {
    const t=document.querySelector('.terminal-instance.active');
    const side=t.querySelector('.terminal-tools').getBoundingClientRect();
    const bar=t.querySelector('${statusBar}').getBoundingClientRect();
    return !t.hasAttribute('data-sf-docked') && side.bottom<=bar.top+1;
  })()`),
  );
  chat.setSize(w, h);
  await delay(500);
  const work = path.join(dir, "shell-home", "work");
  fs.mkdirSync(path.join(work, "项目 A"), { recursive: true });
  fs.writeFileSync(path.join(work, "测试 文件.txt"), "autocomplete");
  const remote = await connect({
    kind: "quick",
    host: {
      name: "远程测试",
      id: "ssh",
      host: "127.0.0.1",
      port,
      user: "bash",
      authMethod: "password",
      password,
    },
  });
  await assert.rejects(query(remote, {}));
  await until(term + ".fw-toggle");
  await click(top);
  await until(tools + " [aria-label='SFTP 文件侧栏']");
  await shot("remote");
  if (process.env.DF_SFTP_OPENSSH && process.env.DF_SMOKE_SFTP) {
    const remotePath = () => evaluate("document.querySelector('.terminal-instance.active [aria-label=远程目录]').value");
    const initial = await remotePath();
    await search("远程目录", initial + "/missing/x");
    await search("远程目录", initial + "/work/");
    await until(options + " [role=option]");
    assert.match(await evaluate("document.querySelector('.sf-path-options').innerText"), /测试 文件.txt/);
    await shot("remote-search");
    await press("项目 A/", options);
    await wait(async () => (await remotePath()).endsWith("/work/项目 A"), "SFTP directory by mouse");
    await search("远程目录", initial + "/wo");
    await until(options + " [role=option]");
    await key("Down");
    await until(options + " [aria-selected=true]");
    await key("Return");
    await wait(async () => (await remotePath()).endsWith("/work"), "SFTP directory by keyboard");
    await search("远程目录", "测试");
    await press("测试 文件.txt", options);
    await until(".re-code .cm-content");
    await wait(() => evaluate("document.querySelector('.re-code .cm-content').innerText.includes('autocomplete')"), "open remote result");
    console.log("PASS SFTP parent lookup, mouse, keyboard, editor");
  }
  assert.equal(
    await evaluate(
      "document.querySelectorAll('.terminal-instance.active .terminal-tools nav [data-page]').length",
    ),
    3,
  );
  assert(!(await evaluate("!!document.querySelector('.terminal-instance.active .local-files')")));
  await evaluate(
    `import('/src/shared/hostWorkspace.ts').then(m=>m.openBoundHostSession('${local.tabId}','left'))`,
  );
  await pathAt(start);
  const split = await evaluate("import('/src/shared/workspaceTabs.ts').then(m=>m.getWorkspaceTabs().split)");
  assert.deepEqual(split, { leftTabId: "chat:" + local.topicId, rightTabId: "terminal:" + local.tabId, focus: "left" });
  assert.equal(requests.length, 0);
  console.log("PASS overlay clears bottom bar, per-tab state, SSH never lists local files");
};
