// DF_SMOKE_FORWARD=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const http = require("node:http");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const host = "127.0.0.1";
let targetPort,
  opens = 0;

function attach(client) {
  client.on("tcpip", (accept, reject, info) => {
    // The temporary SSH server only accepts the HTTP fixture on loopback.
    if (info.destIP !== host || info.destPort !== targetPort || info.srcIP !== host) return reject();
    const socket = net.connect(targetPort, host);
    let channel;
    socket.on("error", () => (channel ? channel.destroy() : reject(2)));
    socket.once("connect", () => {
      opens++;
      channel = accept();
      if (!channel) return socket.destroy();
      channel.on("error", () => socket.destroy());
      channel.on("close", () => socket.destroy());
      channel.pipe(socket).pipe(channel);
    });
  });
}

async function listen(server, port = 0) {
  server.listen(port, host);
  await once(server, "listening");
  return server.address().port;
}
const close = (server) => new Promise((resolve) => server.close(resolve));
async function released(port) {
  const probe = net.createServer();
  await listen(probe, port);
  await close(probe);
}
function get(port, suffix) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: host, port, path: "/" + suffix, agent: false }, (res) => {
      const chunks = [];
      res.on("data", (b) => chunks.push(b));
      res.on("error", reject);
      res.on("end", () => resolve(Buffer.concat(chunks).toString()));
    });
    req.on("error", reject);
    req.setTimeout(5000, () => req.destroy(Error("forward timeout")));
  });
}

async function verify({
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
}) {
  const large = Buffer.alloc(3 * 1024 * 1024 + 13, 65);
  const remote = http.createServer((req, res) =>
    res.end(req.url === "/large" ? large : "forwarded " + req.url),
  );
  const occupied = net.createServer();
  targetPort = await listen(remote);
  const localPort = await listen(occupied);
  const login = (user) =>
    connect({
      kind: "quick",
      host: { id: user, name: user, host, port, user, authMethod: "password", password },
    });
  const tab = await login("bash");
  const terminal = ".terminal-instance.active";
  const toggle = terminal + " .fw-toggle";
  const panel = terminal + " .fw-panel";
  async function checkPanel() {
    const layout = await evaluate(`(() => {
      const pane = document.querySelector('.terminal-instance.active');
      const rect = selector => pane.querySelector(selector).getBoundingClientRect();
      const bar = rect('.terminal-command-bar'), popup = rect('.fw-panel');
      const side = rect('.terminal-tools'), viewport = rect('.terminal-viewport');
      return {
        anchor: Math.abs(popup.right - side.right),
        contained: popup.left >= side.left && popup.top >= side.top && popup.bottom <= side.bottom &&
          (pane.hasAttribute('data-sf-docked') ? side.left >= bar.right - 1 : side.bottom <= bar.top + 1) &&
          side.top >= viewport.top - 12,
        aligned: rect('.tc-gutter').top === rect('.xterm-screen').top,
        overflow: pane.querySelector('.fw-panel').scrollWidth - pane.querySelector('.fw-panel').clientWidth,
      };
    })()`);
    assert(layout.anchor < 1 && layout.contained && layout.aligned && !layout.overflow, JSON.stringify(layout));
  }
  const invoke = (action, extra = {}) =>
    evaluate(
      "window.electronAPI.invoke('ssh:forward'," +
        JSON.stringify({ sessionId: tab.sessionId, tabId: tab.tabId, action, ...extra }) +
        ")",
    );
  const shot = async (name) => {
    if (process.env.DF_BLOCK_SHOTS)
      fs.writeFileSync(
        path.join(process.env.DF_BLOCK_SHOTS, name + ".png"),
        (await chat.capturePage()).toPNG(),
      );
  };
  const id = () =>
    evaluate(
      "import('/src/shared/terminalSessionRegistry.ts').then(m=>m.getTerminalSessionId('" + tab.tabId + "'))",
    );
  const closeTab = () =>
    evaluate(
      "window.dispatchEvent(new CustomEvent('terminal:close-tab',{detail:" +
        JSON.stringify(tab.tabId) +
        "}))",
    );
  try {
    await wait(() => has("命令识别已启用"), "ready shell");
    await assert.rejects(invoke("list", { tabId: "wrong" }));
    await click(toggle);
    await until(panel);
    await checkPanel();
    await press("新建端口转发", panel);
    await field("转发名称", "HTTP 测试服务");
    await field("本地端口", String(localPort));
    await field("远程端口", String(targetPort));
    await click(panel + " input[name=save]");
    await press("启动", panel);
    await wait(() => has("本地端口已占用"), "occupied");
    await checkPanel();
    assert.equal((await invoke("list")).rules.length, 0);
    await shot("occupied");
    await close(occupied);
    await press("启动", panel);
    await wait(() => has("监听中"), "listening");
    await checkPanel();
    const [rule] = (await invoke("list")).rules;
    assert(rule.saved && rule.listening);
    const file = path.join(profile, "ssh-forwards.json");
    const raw = fs.readFileSync(file, "utf8");
    assert(!raw.includes(password) && !raw.includes("listening"));
    assert.equal(opens, 0);
    await click(terminal + " .terminal-tools [data-page=history]");
    await until(terminal + " .ch-panel");
    await click(terminal + " .tt-close");
    assert.equal((await invoke("list")).rules[0].listening, true);
    const actual = await Promise.all([get(localPort, "a"), get(localPort, "b")]);
    assert.deepEqual(actual, ["forwarded /a", "forwarded /b"]);
    assert.equal(opens, 2);
    await click(toggle);
    await until(panel);
    console.log("PASS forwarding remains available after switching tools and closing the sidebar");
    assert((await get(localPort, "large")) === large.toString());
    // Capture the URL without opening a browser on the developer's desktop.
    const { shell } = require("electron");
    const openExternal = shell.openExternal;
    let launched;
    try {
      shell.openExternal = async (url) => {
        launched = url;
      };
      await press("浏览器打开", panel);
      assert.equal(launched, "http://" + host + ":" + localPort + "/");
    } finally {
      shell.openExternal = openExternal;
    }
    await shot("listening");
    await evaluate(
      "Object.defineProperty(navigator.clipboard,'writeText',{value:async value=>{window.copied=value}});true",
    );
    await press("复制地址", panel);
    assert.equal(await evaluate("window.copied"), host + ":" + localPort);
    console.log(
      "PASS port conflict, saved rule, concurrent and large HTTP via SSH, browser URL and copy address",
    );

    await close(remote);
    await assert.rejects(get(localPort, "down"));
    await wait(() => has("远程目标连接失败"), "unreachable service");
    await shot("unreachable");
    await listen(remote, targetPort);
    assert.equal(await get(localPort, "ok"), "forwarded /ok");
    await wait(async () => !(await has("远程目标连接失败")), "service recovery");
    await press("停止", panel);
    await released(localPort);
    assert.equal((await invoke("list")).rules[0].listening, false);
    await press("启动", panel);
    assert.equal(await get(localPort, "again"), "forwarded /again");
    await input(tab, "echo FORWARD_SHELL_OK\r");
    await wait(
      () =>
        evaluate(
          "document.querySelector('.terminal-instance.active .xterm-rows').innerText.includes('FORWARD_SHELL_OK')",
        ),
      "shell",
    );
    console.log("PASS failed target and recovery, stop, rebind, restart and terminal independence");

    const priorOpens = opens;
    const socket = net.connect(localPort, host);
    socket.on("error", () => {});
    await once(socket, "connect");
    await wait(() => opens > priorOpens, "open socket");
    const live = require("../electron/sshService.cjs").getOwnedSession(tab.sessionId, chat.webContents);
    live.conn.destroy();
    await wait(() => socket.destroyed, "client cleanup");
    await released(localPort);
    await btn("重新连接", terminal);
    tab.sessionId = await wait(async () => {
      const next = await id();
      return next && next !== tab.sessionId && next;
    }, "reconnect");
    await until(toggle);
    await click(toggle);
    await wait(() => has("已停止"), "stopped after reconnect");
    await released(localPort);
    await press("启动", panel);
    assert.equal(await get(localPort, "reconnected"), "forwarded /reconnected");
    await closeTab();
    await wait(() => has("关闭将停止 1 条端口转发"), "close confirmation");
    await btn("取消", "[role=dialog]:not(.fw-panel)");
    assert.equal(await get(localPort, "cancel"), "forwarded /cancel");
    await closeTab();
    await btn("确定", "[role=dialog]:not(.fw-panel)");
    await wait(async () => !(await id()), "tab closed");
    await released(localPort);
    console.log("PASS disconnect cleanup, no replay on reconnect, tab close cancel and release");

    const other = await login("zsh");
    assert.equal((await invoke("list", other)).rules.length, 0);
    const same = await login("bash");
    const restored = (await invoke("list", same)).rules;
    assert.equal(restored.length, 1);
    assert(!restored[0].listening);
    await click(toggle);
    await press("删除", panel);
    await press("确认删除", panel);
    await wait(() => has("新建端口转发"), "removed");
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).length, 0);
    assert.equal(requests.length, 0);
    console.log("PASS separate accounts, reopen saved rule stopped, remove rule and zero AI requests");
  } finally {
    remote.closeAllConnections();
    remote.close();
    occupied.close();
  }
}
module.exports = { attach, verify };
