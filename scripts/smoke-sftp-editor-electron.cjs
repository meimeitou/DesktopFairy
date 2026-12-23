// DF_SMOKE_SFTP=1 DF_SFTP_OPENSSH=1 DF_SFTP_EDITOR=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const delay = require("node:timers/promises").setTimeout;
module.exports = async ({
  folder,
  chat,
  sessionId,
  tabId,
  evaluate,
  wait,
  press,
  click,
  visible,
  button,
  invoke,
  requests,
}) => {
  const name = "远程 编辑.ini";
  const file = path.join(folder, name);
  const original = "\ufeffport=8080\r\nkeep=true\r\n";
  fs.writeFileSync(file, original, { mode: 0o640 });
  const read = () => fs.readFileSync(file, "utf8");
  const shot = async (name) => {
    if (process.env.DF_BLOCK_SHOTS)
      fs.writeFileSync(
        path.join(process.env.DF_BLOCK_SHOTS, name + ".png"),
        (await chat.capturePage()).toPNG(),
      );
  };
  const key = async (keyCode, modifiers = []) => {
    for (const type of ["keyDown", "keyUp"]) chat.webContents.sendInputEvent({ type, keyCode, modifiers });
    await delay(120);
  };
  const editor = ".re-code .cm-content";
  const focus = () => evaluate("document.querySelector('.re-code .cm-content').focus()");
  const content = () => evaluate("document.querySelector('.re-code .cm-content')?.innerText");
  const dirty = () => evaluate("document.querySelector('.re-name')?.innerText.includes('●')");
  const replace = async (text) => {
    await focus();
    await key("a", ["meta"]);
    chat.webContents.insertText(text);
    await delay(200);
  };
  await click(button);
  const selector = ".sf-name[title='" + name + "']";
  await visible(selector);
  await evaluate(
    "document.querySelector(" +
      JSON.stringify(selector) +
      ").dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))",
  );
  await visible(editor);
  await delay(350);
  await shot("editor");
  assert((await content()).includes("port=8080"));
  const service = require("../electron/sftpEditorService.cjs");
  const live = require("../electron/sshService.cjs").getOwnedSession(sessionId, chat.webContents);
  assert.throws(() => service.assertWritable(live, file), /编辑器/);
  const { dialog } = require("electron");
  const previous = dialog.showMessageBox;
  try {
    dialog.showMessageBox = async () => ({ response: 1 });
    const listing = await invoke("list");
    const deletion = await invoke("delete", { folder: listing.folder, items: listing.entries });
    assert.match(deletion.failed[0], /编辑器/);
    assert.equal(read(), original);
  } finally {
    dialog.showMessageBox = previous;
  }
  console.log("PASS SFTP delete guarded on open file");
  assert((await invoke("editor:open", { tabId: "alien", file })).error);
  chat.focus();
  await focus();
  await key("f", ["meta"]);
  await visible(".re-code .cm-search");
  await key("Escape");
  await focus();
  await key("a", ["meta"]);
  await key("Left");
  for (let i = 0; i < 9; i++) await key("Right", ["shift"]);
  assert.equal(await evaluate("getSelection().toString()"), "port=8080");
  await press("Pi 修改");
  await visible(".re-body form input");
  await delay(100);
  chat.webContents.insertText("把端口改为 9090");
  await delay(150);
  await press("生成预览");
  await visible(".re-diff");
  assert(!JSON.stringify(requests.at(-1)).includes("keep=true"));
  assert.equal(read(), original);
  await shot("preview");
  await press("应用到草稿");
  await wait(dirty, "dirty");
  assert((await content()).includes("keep=true"));
  assert.equal(read(), original);
  await focus();
  await key("z", ["meta"]);
  await wait(async () => !(await dirty()), "undo");
  console.log("PASS Pi selected range, isolated no tools, diff, apply, undo, search");
  await replace("port=9090\nkeep=true\n");
  await wait(dirty, "dirty manual");
  await click('[aria-label="关闭远程文件"]');
  await visible('[role="dialog"]');
  await key("Escape");
  await wait(() => evaluate("!document.querySelector('[role=dialog]')"), "cancel close");
  assert(await dirty());
  await focus();
  await key("s", ["meta"]);
  await wait(async () => !(await dirty()), "save");
  assert.equal(read(), original.replace("8080", "9090"));
  assert.equal(fs.statSync(file).mode & 0o777, 0o640);
  console.log("PASS safe save, UTF-8 BOM, CRLF, final newline, permissions");
  await replace("port=9292\nkeep=true\n");
  const before = fs.statSync(file);
  const external = original.replace("8080", "9191");
  fs.writeFileSync(file, external);
  fs.utimesSync(file, before.atime, before.mtime);
  await press("保存");
  await visible(".re-alert");
  await press("查看差异");
  await visible(".re-diff");
  assert.equal(read(), external);
  assert(!fs.readdirSync(folder).some((n) => n.endsWith(".part")));
  await shot("conflict");
  await key("Escape");
  await wait(() => evaluate("!document.querySelector('.re-diff')"), "dismiss");
  console.log("PASS same size and timestamp conflict, no overwrite");
  fs.writeFileSync(file, original.replace("8080", "9090"));
  live.conn.destroy();
  await press("重新连接");
  await wait(() => evaluate("!document.querySelector('.re-alert')"), "revalidated");
  assert(await dirty());
  assert((await content()).includes("9292"));
  assert.equal(read(), original.replace("8080", "9090"));
  await press("保存");
  await wait(async () => !(await dirty()), "save after reconnect");
  assert.equal(read(), original.replace("8080", "9292"));
  await click('[aria-label="关闭远程文件"]');
  await wait(() => evaluate("!document.querySelector('.re-name')"), "close");
  assert(!service.hasOpenFiles());
  console.log("PASS reconnect preserves local draft, no automatic write, explicit save and close");
  const newId = await evaluate(
    "import('/src/shared/terminalSessionRegistry.ts').then(m=>m.getTerminalSessionId('" + tabId + "'))",
  );
  const conn = require("../electron/sshService.cjs").getOwnedSession(newId, chat.webContents);
  conn.stream.write("cd work\r");
  await wait(async () => (await invoke("list", { sessionId: newId })).folder === folder, "return to work");
  await click(button);
  await visible(selector);
  await evaluate(
    "document.querySelector(" +
      JSON.stringify(selector) +
      ").dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:300,clientY:200}))",
  );
  await visible(".sf-context");
  await evaluate(
    "[...document.querySelectorAll('.sf-context button')].find(el=>el.innerText.trim()==='打开编辑').click()",
  );
  await visible(editor);
  const count = requests.length;
  await click('[title="引用到聊天（选区或全文）"]');
  await wait(() => evaluate("document.body.innerText.includes('移除引用')"), "stage chat");
  assert.equal(requests.length, count);
  await replace("offline");
  conn.stream.write("exit\r");
  await visible(".re-alert");
  await press("重新连接");
  await wait(() => evaluate("!document.querySelector('.re-alert')"), "fresh shell");
  assert(await dirty());
  assert.equal(read(), original.replace("8080", "9292"));
  await click('[aria-label="关闭远程文件"]');
  await visible('[role="dialog"]');
  await evaluate(
    "[...document.querySelectorAll('[role=dialog] button')].find(b=>b.textContent==='确定').click()",
  );
  await wait(() => evaluate("!document.querySelector('.re-name')"), "discard draft");
  console.log("PASS context menu, chat attachment staged, exit and reconnect, cancel and discard");
};
