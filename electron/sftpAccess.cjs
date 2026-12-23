// One temporary OpenSSH server on a separate exec channel of the authenticated
// connection. Never use the terminal's stdin, Pi's connection or a sudo cache.
const { randomUUID } = require("node:crypto");

const cleanupEvents = ["destroyed", "render-process-gone", "did-navigate"];
const idleMs = 5 * 60_000;
const servers = [
  "/usr/lib/openssh/sftp-server",
  "/usr/libexec/openssh/sftp-server",
  "/usr/lib/ssh/sftp-server",
  "/usr/libexec/sftp-server",
];

// Only fixed absolute executable paths and a locally generated prompt marker
// reach the remote shell. -k with a command ignores and does not update tickets.
function command(prompt) {
  const flags = prompt ? "-S -p " + prompt : "-n";
  return (
    "export LC_ALL=C; " +
    servers
      .map((file) => `if [ -x ${file} ]; then exec /usr/bin/sudo -k ${flags} -u root -- ${file}; fi`)
      .join("; ") +
    "; exit 127"
  );
}

// ssh2 exposes SFTP only as a subsystem. Reuse its v3 codec, with the exec
// stream handling SSH packet splitting and window updates on the real channel.
function protocol(stream) {
  const { SFTP } = require("ssh2/lib/protocol/SFTP.js");
  const transport = {
    channelData: (_, data) => stream.write(data),
    channelClose: () => stream.close(),
  };
  return new SFTP(
    { _protocol: transport },
    {
      type: "session",
      outgoing: { state: "open", packetSize: Infinity, window: Infinity },
    },
  );
}

function start(conn, password, signal, onLoss) {
  return new Promise((resolve, reject) => {
    const prompt = password ? "DF_SFTP_" + randomUUID() : "";
    let stream,
      sftp,
      sent = false,
      ready = false,
      ended = false;
    let stderr = "";
    const timeout = setTimeout(() => finish("SFTP 提权超时，请检查 sudo 权限和服务路径"), 15000);
    const abort = () => finish("已取消 SFTP 提权");
    function finish(reason) {
      if (ended) return;
      ended = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      password = undefined;
      try {
        if (sftp) sftp.destroy();
        else stream?.close();
      } catch {}
      if (ready) onLoss();
      else if (reason === "password") resolve(null);
      else reject(Error(reason));
      sftp?.push(null);
    }
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    const failed = () => finish("无法建立管理员 SFTP 通道，请检查 sudo 和 OpenSSH 服务");
    try {
      conn.exec(command(prompt), (error, ch) => {
        if (error) return failed();
        ch.on("error", failed);
        if (ended) return ch.close();
        stream = ch;
        ch.once("close", (code) => {
          if (code === 127) return finish("未找到 /usr/bin/sudo 或受支持的 OpenSSH sftp-server");
          if (/tty|terminal is required/i.test(stderr))
            return finish("远端 sudo 要求交互终端，无法用于 SFTP");
          if (/not allowed|not in the sudoers|may not run/i.test(stderr))
            return finish("远端 sudo 策略不允许启动管理员 SFTP");
          if (!prompt && /password.*required|需要密码|需要口令/i.test(stderr)) return finish("password");
          finish(prompt ? "sudo 认证失败或无执行权限" : "管理员 SFTP 已关闭或 sudo 未授权");
        });
        ch.stderr.on("error", failed);
        ch.stderr.on("data", (chunk) => {
          if (ended || ready) return;
          stderr = (stderr + chunk.toString()).slice(-4096);
          if (!prompt || !stderr.includes(prompt)) return;
          if (sent) return finish("sudo 密码错误，请重新开启提权");
          sent = true;
          stderr = "";
          try {
            ch.write(password + "\n");
            password = undefined;
            sftp._init();
          } catch {
            failed();
          }
        });
        try {
          sftp = protocol(ch);
          sftp.on("error", failed);
          sftp.once("ready", () => {
            if (ended || (prompt && !sent)) return failed();
            clearTimeout(timeout);
            stderr = "";
            ready = true;
            resolve(sftp);
          });
          ch.on("data", (chunk) => {
            if (ended) return;
            try {
              sftp.push(chunk);
            } catch {
              failed();
            }
          });
          if (!prompt) sftp._init();
        } catch {
          failed();
        }
      });
    } catch {
      failed();
    }
  });
}

function revoke(s, reason) {
  const state = s.files;
  const access = state?.access;
  if (!access) return;
  delete state.access;
  clearTimeout(access.timer);
  access.controller.abort();
  for (const event of cleanupEvents) s.sender.off(event, access.cleanup);
  if (!access.client && !access.waiting) return;
  if (access.client) state.picks.clear();
  for (const job of state.jobs) {
    if (job.grant !== access.id) continue;
    job.abort?.abort();
    if (["queued", "conflict"].includes(job.info.status)) job.info.status = "cancelled";
  }
  // An expired grant must never make an old elevated conflict/retry actionable again.
  state.jobs = state.jobs.filter((j) => j.grant !== access.id);
  if (!state.closed && !s.sender.isDestroyed())
    s.sender.send("sftp:revoked", { sessionId: s.sessionId, grant: access.id, reason });
}

function arm(s, access, delay = idleMs) {
  clearTimeout(access.timer);
  access.timer = setTimeout(() => {
    if (s.files.access === access) revoke(s, "SFTP 提权已超时");
  }, delay);
  access.timer.unref();
}

function requireGrant(s, grant) {
  if (grant === undefined) return;
  const access = s.files?.access;
  if (!access?.client || access.id !== grant) throw Error("SFTP 提权已结束，请重新授权并选择文件");
  return access;
}

async function change(s, p, confirm, active) {
  const state = s.files;
  let access = state.access;
  if (p.action === "stop") {
    if (access && access.id === p.grant) {
      if (access.users || state.jobs.some((j) => j.grant === access.id && active(j.info)))
        throw Error("请先完成或取消当前 SFTP 操作");
      revoke(s);
    }
    return {};
  }
  if (p.action === "start") {
    if (state.closed || access || state.jobs.some((j) => active(j.info)))
      throw Error("请先结束当前 SFTP 操作");
    access = state.access = { id: randomUUID(), controller: new AbortController(), users: 0 };
    access.cleanup = () => {
      if (state.access === access) revoke(s);
    };
    for (const event of cleanupEvents) s.sender.once(event, access.cleanup);
  } else if (p.action === "password" && access?.waiting && p.grant === access.id) {
    access.waiting = false;
    clearTimeout(access.timer);
  } else throw Error("授权已失效，请重新开启提权");

  const current = () => {
    if (state.closed || state.access !== access) throw Error("SSH 会话或授权已失效");
  };
  try {
    const password = p.action === "password" ? p.password : undefined;
    if (p.action === "start") {
      if (!(await confirm())) {
        if (state.access === access) revoke(s);
        return {};
      }
    } else if (
      typeof password !== "string" ||
      !password ||
      password.length > 1024 ||
      /[\r\n\0]/.test(password)
    ) {
      throw Error("无效的 sudo 密码");
    }
    current();
    const client = await start(s.conn, password, access.controller.signal, () => {
      if (state.access === access) revoke(s, "管理员 SFTP 通道已关闭");
    });
    current();
    if (state.jobs.some((j) => active(j.info))) throw Error("请先完成当前文件传输");
    if (!client) {
      access.waiting = true;
      arm(s, access, 60000);
      return { challenge: access.id };
    }
    access.client = client;
    state.picks.clear();
    arm(s, access);
    return { grant: access.id };
  } catch (e) {
    if (state.access === access) revoke(s);
    throw e;
  }
}

function acquire(s, grant) {
  const access = requireGrant(s, grant);
  if (!access) return;
  clearTimeout(access.timer);
  access.users++;
  return {
    client: access.client,
    release() {
      if (--access.users === 0 && s.files.access === access) arm(s, access);
    },
  };
}

module.exports = { acquire, change, requireGrant, revoke };
