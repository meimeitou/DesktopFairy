// DF_SMOKE_RESOURCES=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs
// Set DF_SMOKE_RESOURCES=podman only with a running local podman-machine-default.
const assert = require("node:assert/strict");
const { writeFileSync } = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

let count = 0,
  mode = "linux";
function serve(stream) {
  count++;
  const reply = (text, code = 0) => {
    if (stream.destroyed || !stream.writable) return;
    stream.write(text);
    stream.exit(code);
    stream.end();
  };
  if (mode === "fail") return reply("bad data", 1);
  if (mode === "unsupported") return reply("DF_RESOURCES_UNSUPPORTED\n");
  if (process.env.DF_SMOKE_RESOURCES === "podman") {
    // Send only our fixed sampler to the test VM, never a client command.
    require("node:child_process").execFile(
      "podman",
      ["machine", "ssh", "podman-machine-default", require("../electron/sshResources.cjs").command],
      { timeout: 4500 },
      (err, text) => reply(text || "unavailable", err ? 1 : 0),
    );
    return;
  }
  reply(`DF_RESOURCES_1
host fixture
os "Linux test"
arch x86_64
cpu ${91 * count} 0 0 ${9 * count} 0 0 0 0
cores 4
MemTotal: 1000000
MemAvailable: 200000
disk 10000 9800 98%
load 1 2 3
uptime ${10000 + count}
net ${10000 * count} ${20000 * count}
DF_RESOURCES_END\n`);
}

async function verify({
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
  sendDraft,
  writes,
  btn,
  until,
}) {
  const target = await connect({
    kind: "quick",
    host: {
      id: "linux",
      name: "Linux",
      host: "127.0.0.1",
      port,
      user: "bash",
      authMethod: "password",
      password,
    },
  });
  const bar = ".terminal-instance.active .terminal-command-bar ";
  const button = bar + ".hr-toggle";
  const shot = async (name) => {
    await delay(160);
    if (process.env.DF_BLOCK_SHOTS)
      writeFileSync(path.join(process.env.DF_BLOCK_SHOTS, name + ".png"), (await chat.capturePage()).toPNG());
  };
  const state = () => evaluate("document.querySelector('.terminal-instance.active .hr-toggle')?.title || ''");
  const refresh = async () => {
    await wait(
      () =>
        evaluate(
          "!!document.querySelector('.hr-head button:enabled') && !document.querySelector('.hr-head button:disabled')",
        ),
      "refresh ready",
    );
    await click(".hr-head button");
  };
  const live = require("../electron/sshService.cjs").getOwnedSession(target.sessionId, chat.webContents);
  await assert.rejects(
    evaluate(
      "window.electronAPI.invoke('ssh:resources'," + JSON.stringify({ ...target, tabId: "wrong" }) + ")",
    ),
  );
  await wait(() => has("命令识别已启用"), "shell");
  await wait(async () => /CPU \d+%.*内存 \d+%.*根分区 \d+%/.test(await state()), "rates");
  const before = writes();
  await shot("bar");
  console.log("PASS sampled", await state());
  await click(button);
  await until(".hr-panel .hr-meter");
  const info = () => evaluate("document.querySelector('.hr-panel')?.innerText || ''");
  assert.match(await info(), /平均负载/);
  assert.match(await info(), /↑ .*\/s/);
  if (process.env.DF_SMOKE_RESOURCES === "podman") assert.match(await info(), /Fedora/);
  else assert(await evaluate("!!document.querySelector('.hr-meter[data-level=critical]')"));
  await shot("overview");
  const old = count;
  await wait(() => count > old, "expanded automatic refresh");
  await refresh();
  await wait(() => count > old + 1, "manual refresh");
  const [w, h] = chat.getSize();
  chat.setSize(1010, h);
  await wait(() => evaluate("document.querySelector('.hr-toggle b')?.offsetWidth===0"), "compact");
  await shot("narrow");
  assert(await evaluate("document.querySelector('.hr-panel').getBoundingClientRect().right <= innerWidth"));
  chat.setSize(w, h);
  await delay(300);
  assert.equal(writes(), before);
  console.log("PASS overview, narrow bar, automatic and manual refresh, no shell input");
  await btn("让 Pi 分析", ".hr-panel");
  await until(".diagnosis-draft");
  assert.equal(requests.length, 0);
  assert(
    await evaluate(
      "document.querySelector('.diagnosis-draft + .chat-input-dock textarea').value.includes('性能瓶颈')",
    ),
  );
  await shot("draft");
  await sendDraft(0);
  await wait(() => has("诊断样例回复1"), "Pi response");
  assert.match(JSON.stringify(requests[0].messages), /根分区.*KiB/);
  assert(!requests[0].tools?.length);
  assert.equal(writes(), before);
  console.log("PASS editable snapshot draft, explicit send and tool-free analysis");
  await click(button);
  await until(".hr-panel");
  mode = "fail";
  await refresh();
  await wait(() => has("未能读取主机资源"), "error");
  assert(!(await evaluate("!!document.querySelector('.hr-panel .tc-cta')")));
  await shot("unavailable");
  mode = "unsupported";
  await refresh();
  await wait(() => has("仅支持 Linux 主机"), "unsupported");
  mode = "linux";
  await refresh();
  await until(".hr-panel .hr-meter");
  console.log("PASS failures, unsupported platform and recovery");
  chat.hide();
  await wait(() => !live.resources, "pause on hide");
  const paused = count;
  await delay(3400);
  assert.equal(count, paused);
  chat.show();
  await wait(() => count > paused, "visible again");
  await click(button);
  await input(target, "vim -Nu NONE -i NONE -n\r");
  await wait(() => has("交互程序中"), "Vim");
  const vimWrites = writes();
  await click(button);
  await until(".hr-panel .hr-meter");
  const mark = count;
  await refresh();
  await wait(() => count > mark, "sample with Vim");
  assert.equal(vimWrites, writes());
  await input(target, "\x1b:q!\r");
  await wait(() => evaluate("!document.body.innerText.includes('交互程序中')"), "Vim closed");
  console.log("PASS pause on hide, resume and Vim isolation");
  await evaluate("window.dispatchEvent(new Event('settings:open'))");
  await wait(() => !live.resources, "pause behind settings");
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'}))");
  await wait(async () => /CPU \d+%/.test(await state()), "resume from settings");
  console.log("PASS pause and resume behind settings");
  live.conn.destroy();
  await wait(() => !live.resources, "disconnected");
  await btn("重新连接");
  await wait(async () => /CPU \d+%/.test(await state()), "new session");
  await assert.rejects(evaluate("window.electronAPI.invoke('ssh:resources'," + JSON.stringify(target) + ")"));
  await connect({ kind: "local" });
  await wait(() => evaluate("!document.querySelector('.terminal-instance.active .hr-toggle')"), "local");
  await delay(400);
  const end = count;
  await delay(3300);
  assert.equal(count, end);
  console.log("PASS disconnect cleanup, stale session rejection, inactive tab and local terminal");
}
module.exports = { serve, verify };
