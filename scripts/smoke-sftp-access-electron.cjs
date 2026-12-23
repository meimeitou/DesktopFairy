// DF_SMOKE_SFTP=1 DF_SFTP_OPENSSH=1 DF_SFTP_ACCESS=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs
// No real sudo. The standard subsystem uses OpenSSH -R. On the separate exec
// channel we emulate the sudo challenge and run OpenSSH as the test user.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { dialog } = require("electron");
const { randomUUID } = require("node:crypto");
const delay = require("node:timers/promises").setTimeout;
const password = randomUUID();
let mode = "password",
  starts = 0;
function serve(stream, command, cwd) {
  assert(!command.includes(password));
  assert(command.includes("-u root -- /usr/libexec/sftp-server"));
  const prompt = command.match(/-S -p (DF_SFTP_[a-f0-9-]+)/)?.[1];
  function run(rest) {
    starts++;
    const child = spawn("/usr/libexec/sftp-server", [], { cwd });
    child.stdin.on("error", () => {});
    if (rest) child.stdin.write(rest);
    stream.pipe(child.stdin);
    child.stdout.pipe(stream);
    stream.once("close", () => child.kill());
  }
  if (mode === "nopass") return run();
  if (!prompt) {
    stream.stderr.write("sudo: a password is required\n");
    stream.exit(1);
    return stream.end();
  }
  stream.stderr.write(prompt.slice(0, 8));
  stream.stderr.write(prompt.slice(8));
  let input = Buffer.alloc(0);
  stream.on("data", function read(chunk) {
    input = Buffer.concat([input, chunk]);
    const n = input.indexOf(10);
    if (n < 0) return;
    stream.off("data", read);
    if (input.subarray(0, n).toString() !== password) return stream.stderr.write(prompt);
    run(input.subarray(n + 1));
  });
}

async function verify({
  folder,
  local,
  remote,
  out,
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
  jobs,
}) {
  const live = require("../electron/sshService.cjs").getOwnedSession(sessionId, chat.webContents);
  const name = "settings.ini";
  const file = path.join(folder, name);
  fs.writeFileSync(file, "port=8080", { mode: 0o640 });
  const selector = ".sf-name[title='" + name + "']";
  const start = '[aria-label="SFTP 提权"]';
  const stop = '[aria-label="退出提权"]';
  const login = ".sf-password input";
  const shot = async (name) => {
    await delay(180);
    if (process.env.DF_BLOCK_SHOTS)
      fs.writeFileSync(
        path.join(process.env.DF_BLOCK_SHOTS, name + ".png"),
        (await chat.capturePage()).toPNG(),
      );
  };
  const previous = dialog.showMessageBox;
  let approve = false,
    prompts = 0;
  dialog.showMessageBox = async (_, options) => {
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    assert(options.detail.includes("bash@127.0.0.1:"));
    prompts++;
    return { response: approve ? 1 : 0 };
  };
  const auth = async (pw) => {
    await click(start);
    await visible(login);
    await evaluate("document.querySelector('.sf-password input').value=" + JSON.stringify(pw));
    await click(".sf-password button[type=submit]");
  };
  const idle = () => wait(() => evaluate("!document.querySelector('.sf-panel [role=status]')"), "idle");
  try {
    await click(button);
    await visible(selector);
    await click(start);
    await wait(() => prompts === 1, "native confirmation");
    await idle();
    assert(!live.files.access && !starts);
    await assert.rejects(invoke("access", { action: "start", tabId: "different" }));
    approve = true;
    await click(start);
    await visible(login);
    await shot("challenge");
    await click(".sf-password button[type=button]");
    await wait(() => !live.files.access, "cancel password");
    await idle();
    await auth("wrong");
    await visible(".sf-error");
    assert(!live.files.access && !starts);
    await auth(password);
    await visible(stop);
    await idle();
    await visible(selector);
    const grant = live.files.access.id;
    assert.equal(starts, 1);
    await shot("granted");
    console.log("PASS scope, cancel, password rejection, interactive authentication");
    dialog.showOpenDialog = async () => ({ filePaths: [local] });
    await press("上传文件或文件夹");
    await visible(".sf-picked");
    await press("上传");
    await wait(async () => (await jobs()).some((j) => j.elevated && j.status === "completed"), "upload");
    assert(fs.readFileSync(remote).equals(fs.readFileSync(local)));
    await invoke("download", { grant, paths: [remote] });
    await wait(async () => (await jobs()).filter((j) => j.status === "completed").length === 2, "download");
    assert(fs.readFileSync(out).equals(fs.readFileSync(local)));
    const item = (await invoke("list", { grant, dir: folder })).entries.find(
      (e) => e.name === path.basename(remote),
    );
    const normal = await invoke("delete", { folder, items: [item] });
    assert(normal.failed.length && fs.existsSync(remote));
    assert.deepEqual((await invoke("delete", { grant, folder, items: [item] })).failed, []);
    assert(!fs.existsSync(remote));
    console.log(
      "PASS real OpenSSH multi-MiB upload/download and deletion, ordinary requests remain read-only",
    );
    await evaluate(
      "document.querySelector(" +
        JSON.stringify(selector) +
        ").dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))",
    );
    await visible(".re-code .cm-content");
    assert(await evaluate("document.querySelector('.re-bar [aria-label=引用到聊天]').disabled"));
    await delay(350);
    chat.focus();
    await evaluate("document.querySelector('.re-code .cm-content').focus()");
    for (const type of ["keyDown", "keyUp"])
      chat.webContents.sendInputEvent({ type, keyCode: "a", modifiers: ["meta"] });
    await wait(() => evaluate("getSelection().toString()==='port=8080'"), "editor selection");
    chat.webContents.insertText("port=9090");
    await wait(
      () => evaluate("document.querySelector('.re-code .cm-content').innerText.trim()==='port=9090'"),
      "new text",
    );
    await wait(() => evaluate("!document.querySelector('.re-bar .re-save').disabled"), "dirty");
    approve = false;
    const before = prompts;
    await press("保存");
    await wait(() => prompts > before, "cancel save");
    await delay(150);
    assert.equal(fs.readFileSync(file, "utf8"), "port=8080");
    approve = true;
    await press("保存");
    await wait(() => fs.readFileSync(file, "utf8") === "port=9090", "editor publish");
    assert.equal(fs.statSync(file).mode & 0o777, 0o640);
    await shot("editor");
    await click(stop);
    await visible(start);
    await visible(".re-alert");
    await visible(selector);
    await assert.rejects(invoke("list", { grant }));
    assert(!live.files.access);
    console.log("PASS save confirmation, mode preservation, Pi isolation and stale grant rejection");
    await click('[aria-label="关闭远程文件"]');
    mode = "nopass";
    await click(start);
    await visible(stop);
    await idle();
    await click(".terminal-tools [data-page=history]");
    await visible(".terminal-tools .ch-panel");
    await wait(() => !live.files.access && !live.files.closed, "leaving the files page revokes elevated access");
    await click(button);
    await visible(start);
    await click(start);
    await visible(stop);
    await idle();
    await click(".terminal-tools .tt-close");
    await wait(() => !live.files.access && !live.files.closed, "panel close");
    await click(button);
    await visible(start);
    await click(start);
    await visible(stop);
    await idle();
    const beforeReconnect = starts;
    assert.equal(beforeReconnect, 4);
    live.conn.destroy();
    await press("重新连接");
    await wait(() => evaluate("document.body.innerText.includes('命令识别已启用')"), "reconnected");
    await click(button);
    await visible(start);
    assert(!live.files.access);
    assert.equal(starts, beforeReconnect);
    assert.equal(requests.length, 0);
    console.log("PASS passwordless, switch page and panel close revoke elevation, reconnect with no elevation, zero AI requests");
  } finally {
    dialog.showMessageBox = previous;
  }
}
module.exports = { serve, verify };
