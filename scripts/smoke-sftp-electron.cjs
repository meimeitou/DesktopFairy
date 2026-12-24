// DF_SMOKE_SFTP=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { dialog } = require("electron");
const { randomBytes, createHash } = require("node:crypto");
const delay = require("node:timers/promises").setTimeout;
module.exports = async ({ dir, connect, port, password, evaluate, click, wait, chat, input, requests }) => {
  const root = path.join(dir, "remote");
  const cwd = path.join(dir, "shell-home", "work");
  fs.mkdirSync(cwd);
  const openssh = !!process.env.DF_SFTP_OPENSSH;
  const folder = openssh ? fs.realpathSync(cwd) : path.join(root, cwd);
  fs.mkdirSync(folder, { recursive: true });
  const file = "测试 文件.bin",
    local = path.join(dir, file),
    remote = path.join(folder, file),
    out = path.join(dir, "copy");
  const empty = path.join(dir, "empty");
  fs.writeFileSync(local, randomBytes(3145729));
  fs.writeFileSync(empty, "");
  dialog.showOpenDialog = async () => ({ filePaths: [local, empty] });
  dialog.showSaveDialog = async () => ({ filePath: out });
  const target = await connect({
    kind: "quick",
    host: {
      id: "current",
      name: "Alpha",
      host: "127.0.0.1",
      port,
      user: "bash",
      authMethod: "password",
      password,
    },
  });
  let { sessionId, tabId } = target;
  const invoke = (op, data = {}) =>
    evaluate(
      "window.electronAPI.invoke('sftp:" + op + "'," + JSON.stringify({ tabId, sessionId, ...data }) + ")",
    );
  const jobs = () => invoke("transfers");
  const visible = (selector) =>
    wait(() => evaluate("!!document.querySelector(" + JSON.stringify(selector) + ")"), selector);
  const press = async (name) => {
    const code =
      'Array.from(document.querySelectorAll(".terminal-instance.active button")).find(b=>b.textContent.trim()===' +
      JSON.stringify(name) +
      ")";
    await wait(() => evaluate("!!" + code), name);
    await evaluate(code + ".click()");
  };
  try {
    await assert.rejects(invoke("list", { tabId: "wrong" }));
    await wait(() => evaluate("document.body.innerText.includes('命令识别已启用')"), "shell");
    await input(target, "cd work\r");
    await wait(async () => (await invoke("list")).folder === (openssh ? folder : cwd), "remote cwd");
    console.log("PASS authenticated cwd, wrong tab rejected");
    const button = '[aria-label="远程文件"]';
    if (process.env.DF_STAGE5) return await require("./smoke-terminal-stability-electron.cjs")({
      folder, chat, evaluate, wait, click, visible, button, input, target, requests, connect
    });
    if (process.env.DF_SFTP_ACCESS) {
      assert(openssh);
      return await require("./smoke-sftp-access-electron.cjs").verify({
        folder, local, remote, out, chat, sessionId, tabId, evaluate, wait, press, click, visible, button, invoke, requests, jobs
      });
    }
    if (process.env.DF_SFTP_EDITOR) {
      return await require("./smoke-sftp-editor-electron.cjs")({
        folder, chat, sessionId, tabId, evaluate, wait, press, click, visible, button, invoke, requests
      });
    }
    await click(button);
    await press("上传文件或文件夹");
    await visible(".sf-picked");
    await delay(200);
    if (process.env.DF_BLOCK_SHOTS)
      fs.writeFileSync(path.join(process.env.DF_BLOCK_SHOTS, "df87.png"), (await chat.capturePage()).toPNG());
    await press("上传");
    const done = async (count) =>
      wait(async () => {
        const list = await jobs();
        const error = list.find((j) => j.status === "failed");
        if (error) throw Error(JSON.stringify(error));
        return list.filter((j) => j.status === "completed").length === count;
      }, "transfer");
    await done(2);
    assert.equal(fs.statSync(path.join(folder, "empty")).size, 0);
    const hash = (p) => createHash("sha256").update(fs.readFileSync(p)).digest("hex");
    assert.equal(hash(local), hash(remote));
    const context = async (name) => {
      // Upload completion precedes the asynchronous directory refresh.
      await visible(".sf-name[title=" + JSON.stringify(name) + "]");
      const point = await evaluate(
        "(()=>{const b=[...document.querySelectorAll('.sf-name')].find(el=>el.title===" +
          JSON.stringify(name) +
          ");const r=b.getBoundingClientRect();return {x:Math.round(r.right-8),y:Math.round(r.y+8)}})()",
      );
      for (const type of ["mouseMove", "mouseDown", "mouseUp"])
        chat.webContents.sendInputEvent({ type, ...point, button: "right", clickCount: 1 });
      await visible(".sf-context");
    };
    const action = async (label) => {
      await evaluate(
        "[...document.querySelectorAll('.sf-context button')].find(el=>el.innerText.trim()===" +
          JSON.stringify(label) +
          ").click()",
      );
      await wait(() => evaluate("!document.querySelector('.sf-context')"), "dismiss");
    };
    await context(file);
    await action("下载");
    await done(3);
    assert.equal(hash(local), hash(out));
    console.log("PASS real panel, binary SHA-256 roundtrip, unicode, empty file");
    if (process.env.DF_SFTP_MENU) {
      const names = ["empty", file];
      await evaluate(
        "Object.defineProperty(navigator.clipboard,'writeText',{value:async value=>{window.copied=value}});true",
      );
      await context(file);
      await delay(200);
      assert(
        await evaluate(
          "(()=>{const r=document.querySelector('.sf-context').getBoundingClientRect();return r.right<innerWidth && r.bottom<innerHeight})()",
        ),
      );
      if (process.env.DF_BLOCK_SHOTS)
        fs.writeFileSync(
          path.join(process.env.DF_BLOCK_SHOTS, "menu.png"),
          (await chat.capturePage()).toPNG(),
        );
      await action("复制路径");
      assert.equal(await evaluate("window.copied"), posixPath(file));
      function posixPath(name) {
        return path.join(openssh ? folder : cwd, name);
      }
      await context(file);
      await evaluate(
        "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))",
      );
      await wait(() => evaluate("!document.querySelector('.sf-context')"), "escape");
      let response = 0,
        dialogs = 0;
      dialog.showMessageBox = async (_, opts) => {
        assert.equal(opts.defaultId, 0);
        assert.equal(opts.cancelId, 0);
        assert(opts.detail.includes(posixPath(file)));
        dialogs++;
        return { response };
      };
      await context(file);
      await action("删除…");
      await wait(() => dialogs === 1, "cancel");
      assert.equal(hash(local), hash(remote));
      await click('[aria-label="选择 empty"]');
      await context(file);
      await action("复制路径");
      assert.deepEqual((await evaluate("window.copied")).split("\n").sort(), names.map(posixPath).sort());
      await context(file);
      response = 1;
      await action("删除…");
      await wait(() => !fs.existsSync(remote) && !fs.existsSync(path.join(folder, "empty")), "delete files");
      await wait(() => evaluate("!document.querySelector('.sf-name')"), "refresh");
      assert.equal(dialogs, 2);
      fs.mkdirSync(path.join(folder, "keep"));
      fs.mkdirSync(path.join(folder, "remove"));
      fs.writeFileSync(path.join(folder, "keep", "child"), "content");
      fs.writeFileSync(remote, "original");
      const listing = await invoke("list");
      dialog.showMessageBox = async () => ({ response: 1 });
      fs.writeFileSync(remote, "changed after listing");
      const deletion = await invoke("delete", { folder: listing.folder, items: listing.entries });
      assert.equal(deletion.failed.length, 2);
      assert(!fs.existsSync(path.join(folder, "remove")));
      assert.equal(fs.readFileSync(path.join(folder, "keep", "child"), "utf8"), "content");
      assert.equal(fs.readFileSync(remote, "utf8"), "changed after listing");
      console.log("PASS empty directory deletion, protected changed file and nonempty directory");
      console.log("PASS context menu bounds, Esc, copy path, cancel, batch file deletion, refresh");
      return;
    }
    if (process.env.DF_SFTP_TREE) {
      const rootDir = openssh ? folder : cwd;
      const listing = () => evaluate("document.querySelector('.sf-panel input[aria-label=远程目录]')?.value");
      const at = async (p) => wait(async () => (await listing()) === p, "sidebar " + p);
      await visible("[data-sf-docked] .sf-panel");
      const rect = () =>
        evaluate(
          "(()=>{const r=document.querySelector('.sf-panel').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width}})()",
        );
      const start = await rect();
      const debug = chat.webContents.debugger;
      debug.attach();
      try {
        const send = (type, x, buttons) =>
          debug.sendCommand("Input.dispatchMouseEvent", {
            type,
            x,
            y: start.y + 80,
            button: "left",
            buttons,
            clickCount: 1,
          });
        await send("mouseMoved", start.x + 1, 0);
        await send("mousePressed", start.x + 1, 1);
        await send("mouseMoved", start.x - 36, 1);
        await delay(150);
        await send("mouseReleased", start.x - 36, 0);
      } finally {
        debug.detach();
      }
      await wait(async () => (await rect()).width > start.width + 24, "resize sidebar");
      await click(button);
      await wait(() => evaluate("!document.querySelector('.sf-panel')"), "close panel");
      await click(button);
      await visible("[data-sf-docked] .sf-panel");
      assert((await rect()).width > start.width + 24);
      console.log("PASS dock resize and reopen");
      await at(rootDir);
      await input(target, "cd ..\r");
      await at(path.dirname(rootDir));
      await press("work");
      await at(rootDir);
      await input(target, "true\r");
      await delay(400);
      assert.equal(await listing(), rootDir);
      await input(target, "cd work\r");
      await at(rootDir);
      await click('[aria-label="跟随终端目录"]');
      await input(target, "cd ..\r");
      await delay(400);
      assert.equal(await listing(), rootDir);
      await click('[aria-label="跟随终端目录"]');
      await at(path.dirname(rootDir));
      await input(target, "cd work\r");
      await at(rootDir);
      console.log("PASS docked panel, live shell follow, manual browsing, follow toggle");
      const tree = path.join(dir, "项目 A"),
        dest = path.join(dir, "downloads");
      fs.mkdirSync(dest);
      fs.mkdirSync(path.join(tree, "nested", "empty-dir"), { recursive: true });
      fs.writeFileSync(path.join(tree, "nested", "file.bin"), randomBytes(300001));
      fs.writeFileSync(path.join(tree, ".hidden"), "hidden");
      fs.writeFileSync(path.join(tree, "zero"), "");
      dialog.showOpenDialog = async (_, options) => ({
        filePaths: options.properties.includes("openFile") ? [tree] : [dest],
      });
      const upload = async () => {
        await press("上传文件或文件夹");
        await visible(".sf-picked");
        await evaluate("document.querySelector('.sf-panel input[aria-label=远程目录]').focus()");
        await click(".sf-panel input[aria-label=远程目录]");
        await visible(".sf-path-options");
        const matches = await evaluate("document.querySelector('.sf-path-options').innerText");
        assert(!matches.includes("测试 文件.bin") && !matches.includes("empty"));
        if (fs.existsSync(path.join(folder, "项目 A"))) assert(matches.includes("项目 A/"));
        await evaluate("document.querySelector('.sf-panel input[aria-label=远程目录]').blur()");
        await press("上传");
      };
      await upload();
      await done(4);
      const verify = (base) => {
        assert(fs.statSync(path.join(base, "nested", "empty-dir")).isDirectory());
        for (const name of [".hidden", "zero", "nested/file.bin"])
          assert.equal(hash(path.join(tree, name)), hash(path.join(base, name)));
      };
      verify(path.join(folder, "项目 A"));
      await visible('[aria-label="选择 项目 A"]');
      await click('[aria-label="全选"]');
      assert.equal(await evaluate("document.querySelectorAll('.sf-list input:checked').length"), 3);
      await click('[aria-label="全选"]');
      await evaluate(
        `(()=>{const items=document.querySelectorAll(".sf-name"); items[0].dispatchEvent(new MouseEvent("click",{bubbles:true,metaKey:true}));})()`,
      );
      await delay(80);
      await evaluate(
        `document.querySelectorAll(".sf-name")[2].dispatchEvent(new MouseEvent("click",{bubbles:true,shiftKey:true}))`,
      );
      assert.equal(await evaluate("document.querySelectorAll('.sf-list input:checked').length"), 3);
      await input(target, "cd ..\r");
      await delay(400);
      assert.equal(await listing(), rootDir);
      await click('[aria-label="全选"]');
      await at(path.dirname(rootDir));
      await input(target, "cd work\r");
      await at(rootDir);
      console.log("PASS Cmd, Shift and deferred follow during selection");
      await click('[aria-label="选择 项目 A"]');
      await click('[aria-label="选择 测试 文件.bin"]');
      await delay(200);
      if (process.env.DF_BLOCK_SHOTS)
        fs.writeFileSync(
          path.join(process.env.DF_BLOCK_SHOTS, "sidebar.png"),
          (await chat.capturePage()).toPNG(),
        );
      await press("下载所选");
      await done(6);
      verify(path.join(dest, "项目 A"));
      assert.equal(hash(local), hash(path.join(dest, file)));
      await upload();
      await press("保留两者");
      await done(7);
      verify(path.join(folder, "项目 A (1)"));
      console.log("PASS recursive upload, mixed multi-download, empty folders, hidden files, keep both");
      const bad = path.join(dir, "bad");
      fs.mkdirSync(bad);
      fs.symlinkSync(local, path.join(bad, "link"));
      dialog.showOpenDialog = async () => ({ filePaths: [bad] });
      await upload();
      await wait(async () => (await jobs()).at(-1).status === "failed", "symlink");
      assert.match((await jobs()).at(-1).error, /符号链接/);
      assert(!fs.existsSync(path.join(folder, "bad")));
      const cancel = path.join(dir, "cancel");
      fs.mkdirSync(cancel);
      fs.writeFileSync(path.join(cancel, "big"), "");
      fs.truncateSync(path.join(cancel, "big"), 512 * 1024 ** 2);
      dialog.showOpenDialog = async () => ({ filePaths: [cancel] });
      await upload();
      await wait(async () => (await jobs()).at(-1).bytes > 0, "start folder");
      await click('[title="取消传输"]');
      await wait(async () => (await jobs()).at(-1).status === "cancelled", "cancel folder");
      assert(!fs.existsSync(path.join(folder, "cancel")));
      assert(!fs.readdirSync(folder).some((f) => f.endsWith(".part")));
      console.log("PASS symlink rejected, folder cancellation cleanup");
      if (!openssh) {
        fs.truncateSync(path.join(cancel, "big"), 32 * 1024 ** 2);
        fs.mkdirSync(path.join(cancel, "child"));
        await upload();
        await wait(async () => {
          const last = (await jobs()).at(-1);
          return last.status === "running" && last.bytes > 0;
        }, "folder active");
        const old = sessionId;
        require("../electron/sshService.cjs").getOwnedSession(old, chat.webContents).conn.destroy();
        await press("重新连接");
        sessionId = await wait(async () => {
          const next = await evaluate(
            `import('/src/shared/terminalSessionRegistry.ts').then(m=>m.getTerminalSessionId('${tabId}'))`,
          );
          return next !== old && next;
        }, "new shell");
        const last = (await jobs()).at(-1);
        assert.equal(last.status, "failed");
        await invoke("retry", { id: last.id });
        await wait(async () => (await jobs()).at(-1).status === "completed", "folder retry");
        assert.equal(fs.statSync(path.join(folder, "cancel", "big")).size, 32 * 1024 ** 2);
        assert(fs.statSync(path.join(folder, "cancel", "child")).isDirectory());
        assert(!fs.readdirSync(folder).some((f) => f.endsWith(".part")));
        console.log("PASS interrupted tree, reconnect, retry at original location and cleanup");
      }
      return;
    }
    const drop = async () => {
      const debug = chat.webContents.debugger;
      debug.attach();
      try {
        await evaluate("document.body.insertAdjacentHTML('beforeend','<input id=fixture type=file>')");
        const { root } = await debug.sendCommand("DOM.getDocument");
        const { nodeId } = await debug.sendCommand("DOM.querySelector", {
          nodeId: root.nodeId,
          selector: "#fixture",
        });
        await debug.sendCommand("DOM.setFileInputFiles", { nodeId, files: [local] });
        await evaluate(
          "(()=>{const el=document.querySelector('#fixture'),dataTransfer=new DataTransfer();dataTransfer.items.add(el.files[0]);document.querySelector('.terminal-instance.active .terminal-xterm-host').dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true,cancelable:true}));el.remove()})()",
        );
      } finally {
        debug.detach();
      }
      await press("上传");
    };
    const sentinel = require("../electron/sshService.cjs").getOwnedSession(sessionId, chat.webContents);
    await input(target, "vim -Nu NONE -i NONE -n\r");
    await delay(500);
    const epoch = sentinel.inputEpoch;
    await drop();
    await press("保留两者");
    await done(4);
    assert.equal(sentinel.inputEpoch, epoch);
    await input(target, "\x1b:q!\r");
    await delay(400);
    console.log("PASS transfer during vim without PTY input");
    assert.equal(hash(local), hash(path.join(folder, "测试 文件 (1).bin")));
    await drop();
    await press("跳过");
    await wait(async () => (await jobs()).at(-1).status === "cancelled", "skip");
    console.log("PASS real file drop, keep both, skip");
    if (openssh) {
      fs.chmodSync(remote, 0o640);
      fs.writeFileSync(local, randomBytes(65539));
      await drop();
      await press("覆盖");
      await done(5);
      assert.equal(hash(remote), hash(local));
      assert.equal(fs.statSync(remote).mode & 0o777, 0o640);
      console.log("PASS OpenSSH atomic overwrite preserving mode");
      return;
    }
    await context(file);
    const before = requests.length;
    await action("引用到聊天");
    await visible(".diagnosis-draft");
    assert((await evaluate("document.querySelector('.diagnosis-draft').innerText")).includes(file));
    assert.equal(before, requests.length);
    console.log("PASS chat draft only");
    await evaluate(
      `(()=>{const el=document.querySelector('.chat-input-dock textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'只检查文件');el.dispatchEvent(new Event('input',{bubbles:true}));})()`,
    );
    await delay(120);
    await click(".chat-input-dock .chat-send-btn");
    await wait(
      () =>
        requests
          .slice(before)
          .some(
            (r) =>
              JSON.stringify(r.messages).includes(file) && JSON.stringify(r.messages).includes("只检查文件"),
          ),
      "manual send",
    );
    await wait(() => evaluate("!document.querySelector('.diagnosis-draft')"), "clear draft");
    console.log("PASS explicit send and clear reference");
    fs.truncateSync(local, 1024 ** 3);
    await drop();
    await press("保留两者");
    await wait(async () => (await jobs()).at(-1).status === "running", "running");
    await delay(100);
    await click('[title="取消传输"]');
    await wait(async () => (await jobs()).at(-1).status === "cancelled", "cancel");
    assert(!fs.readdirSync(folder).some((f) => f.endsWith(".part")));
    assert.equal(hash(out), hash(remote));
    console.log("PASS cancel and cleanup");
    fs.truncateSync(local, 16 * 1024 ** 2);
    await drop();
    await press("保留两者");
    const svc = require("../electron/sshService.cjs");
    const live = svc.getOwnedSession(sessionId, chat.webContents);
    await wait(async () => (await jobs()).at(-1).bytes > 0, "restart");
    live.conn.destroy();
    await press("重新连接");
    const old = sessionId;
    sessionId = await wait(async () => {
      const next = await evaluate(
        `import('/src/shared/terminalSessionRegistry.ts').then(m=>m.getTerminalSessionId('${tabId}'))`,
      );
      return next !== old && next;
    }, "reconnection");
    assert.equal((await jobs()).at(-1).status, "failed");
    await press("重试");
    await press("保留两者");
    await done(1);
    assert.equal(hash(local), hash(path.join(folder, "测试 文件 (2).bin")));
    assert(!fs.readdirSync(folder).some((f) => f.endsWith(".part")));
    console.log("PASS reconnect, manual retry, cleanup");
    if (process.env.DF_SFTP_LARGE) {
      const big = path.join(dir, "large.bin");
      fs.writeFileSync(big, "");
      fs.truncateSync(big, 1024 ** 3);
      dialog.showOpenDialog = async () => ({ filePaths: [big] });
      await click(button);
      await press("上传文件或文件夹");
      await press("上传");
      await wait(async () => (await jobs()).at(-1).fileName === "large.bin", "large file queued");
      const start = Date.now(),
        rss = process.memoryUsage().rss;
      let peak = rss;
      await input({ sessionId }, "echo STILL_INTERACTIVE\r");
      for (let i = 0; i < 900; i++) {
        const last = (await jobs()).at(-1);
        if (last.status === "completed") break;
        assert.notEqual(last.status, "failed", last.error);
        peak = Math.max(peak, process.memoryUsage().rss);
        await delay(200);
      }
      await done(2);
      const final = path.join(root, path.dirname(cwd), "large.bin");
      assert.equal(fs.statSync(final).size, 1024 ** 3);
      assert(await evaluate("document.body.innerText.includes('STILL_INTERACTIVE')"));
      console.log("PASS 1 GiB", Date.now() - start, "ms, RSS delta MiB", (peak - rss) / 2 ** 20);
    }
    await input({ sessionId }, "cd work\r");
    await wait(async () => (await invoke("list")).folder === cwd, "cwd after reconnect");
    await drop();
    await press("覆盖");
    await wait(async () => (await jobs()).at(-1).status === "failed", "atomic unsupported");
    assert((await jobs()).at(-1).error.includes("原子覆盖"));
    assert.equal(hash(out), hash(remote));
    assert(!fs.readdirSync(folder).some((f) => f.endsWith(".part")));
    console.log("PASS unsupported atomic overwrite preserves original");
    const second = await connect({
      kind: "quick",
      host: {
        id: "second",
        name: "Beta",
        host: "127.0.0.1",
        port,
        user: "zsh",
        authMethod: "password",
        password,
      },
    });
    assert.notEqual(second.tabId, tabId);
    assert.equal((await invoke("transfers", { tabId: second.tabId, sessionId: second.sessionId })).length, 0);
    await assert.rejects(invoke("retry", { tabId: second.tabId, id: (await jobs()).at(-1).id }));
    console.log("PASS separate SSH tab queues");
  } catch (e) {
    console.error(await jobs().catch(() => null), await evaluate("document.body.innerText.slice(-650)"));
    throw e;
  }
};
