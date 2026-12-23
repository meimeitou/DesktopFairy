const net = require("node:net");
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

const loopback = "127.0.0.1";
function validate(rule) {
  const { localPort, remotePort } = rule;
  if (![localPort, remotePort].every((p) => Number.isInteger(p) && p >= 1 && p <= 65535))
    throw Error("端口必须是 1 到 65535 的整数");
  const name = typeof rule.name === "string" ? rule.name.trim() : "";
  const remoteHost = typeof rule.remoteHost === "string" ? rule.remoteHost.trim() : "";
  if (name.length > 64 || /[\x00-\x1f\x7f]/.test(name)) throw Error("名称最多 64 个字符且不能包含控制字符");
  if (remoteHost.length > 254 || /[\x00-\x20\x7f]/.test(remoteHost)) throw Error("远程地址无效");
  const dns = remoteHost.replace(/\.$/, "");
  if (
    !net.isIP(remoteHost) &&
    (!dns ||
      dns.length > 253 ||
      /^[\d.]+$/.test(dns) ||
      !dns.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))
  )
    throw Error("远程地址请填写主机名或 IP，不含协议和端口");
  return { name, localPort, remoteHost, remotePort };
}

// Store only explicit rules, never authentication material or running state.
function createRuleStore(file) {
  let saved = [];
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    saved = data.map((r) => {
      if (!/^[a-f0-9]{64}$/.test(r.scope) || typeof r.id !== "string" || !r.id) throw Error();
      return { scope: r.scope, id: r.id, ...validate(r) };
    });
  } catch (e) {
    if (e.code !== "ENOENT") throw Error("无法读取已保存的转发规则，请检查 ssh-forwards.json");
  }
  function replace(next) {
    const tmp = file + "." + randomUUID() + ".tmp";
    try {
      fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: "wx" });
      fs.renameSync(tmp, file);
      saved = next;
    } catch {
      try {
        fs.unlinkSync(tmp);
      } catch {}
      throw Error("转发规则保存失败，请检查本机存储");
    }
  }
  return {
    list: (scope) => saved.filter((r) => r.scope === scope).map(({ scope: _, ...r }) => r),
    add: (scope, rule) => replace([...saved, { scope, ...rule }]),
    remove: (scope, id) => replace(saved.filter((r) => r.scope !== scope || r.id !== id)),
  };
}

function listenError(error) {
  if (error.code === "EADDRINUSE") return "本地端口已占用，请选择其他端口";
  if (error.code === "EACCES" || error.code === "EPERM") return "无权监听此端口，请换用其他端口";
  return "无法监听本地端口";
}

// A listener belongs to exactly one SSH transport. Each socket gets a separate
// direct-tcpip channel; an error on one pair must not interrupt its siblings.
function listener(conn, rule, changed) {
  const clients = new Set();
  let stopped = false;
  let rejectBind;
  const server = net.createServer({ allowHalfOpen: true, pauseOnConnect: true }, connect);
  const state = { error: "", listening: false, start, stop };
  function stop() {
    if (stopped) return;
    stopped = true;
    state.listening = false;
    rejectBind?.(Error("SSH 连接已变化，转发未启动"));
    server.close();
    for (const close of clients) close();
  }
  function start() {
    return new Promise((resolve, reject) => {
      rejectBind = reject;
      server.on("error", (error) => {
        if (stopped) return;
        state.error = listenError(error);
        reject(Error(state.error));
        stop();
        changed();
      });
      server.listen({ host: loopback, port: rule.localPort, exclusive: true }, () => {
        if (stopped) {
          server.close();
          return;
        }
        rejectBind = undefined;
        state.listening = true;
        resolve();
      });
    });
  }
  function setError(message) {
    if (stopped || message === state.error) return;
    state.error = message;
    changed();
  }
  function connect(socket) {
    if (stopped) {
      socket.destroy();
      return;
    }
    let stream;
    const timer = setTimeout(() => fail("连接远程目标超时"), 15000);
    function release(channel) {
      // A late open callback can arrive after ssh2 has disposed its transport.
      try {
        channel.destroy();
      } catch {
        /* transport already closed */
      }
    }
    function close() {
      if (!clients.delete(close)) return;
      clearTimeout(timer);
      socket.destroy();
      if (stream) release(stream);
    }
    function fail(message) {
      if (!clients.has(close)) return;
      setError(message);
      close();
    }
    clients.add(close);
    socket.on("error", close);
    socket.once("close", close);
    function opened(err, channel) {
      if (err)
        return fail(err.reason === 1 ? "SSH 服务器拒绝转发" : "远程目标连接失败，请检查地址、端口和服务");
      channel.on("error", () => fail("远程连接中断"));
      if (!clients.has(close)) {
        release(channel);
        return;
      }
      clearTimeout(timer);
      stream = channel;
      setError("");
      // Preserve half-closes and allow already queued response bytes to drain.
      stream.once("close", () => {
        if (!socket.destroyed) socket.destroySoon();
      });
      stream.pipe(socket);
      socket.pipe(stream);
    }
    try {
      conn.forwardOut(socket.remoteAddress, socket.remotePort, rule.remoteHost, rule.remotePort, opened);
    } catch {
      fail("SSH 转发通道不可用");
    }
  }
  return state;
}

function createService(getStore) {
  const sessions = new Map();
  function stateFor(s) {
    if (s.disposed || !s.editorIdentity) throw Error("SSH 连接不可用");
    if (!sessions.has(s)) {
      const scope = createHash("sha256")
        .update(JSON.stringify([s.savedHostId, s.editorIdentity]))
        .digest("hex");
      const db = getStore();
      sessions.set(s, { scope, db, temporary: s.forwardDrafts || [], active: new Map(), revision: 0 });
    }
    return sessions.get(s);
  }
  function rules(state) {
    return [...state.temporary, ...state.db.list(state.scope).map((r) => ({ ...r, saved: true }))];
  }
  function snapshot(s, state) {
    return {
      sessionId: s.sessionId,
      tabId: s.tabId,
      revision: state.revision,
      host: s.remoteUser + "@" + s.remoteHost + ":" + s.remotePort,
      rules: rules(state).map((r) => {
        const active = state.active.get(r.id);
        return { ...r, listening: !!active?.listening, error: active?.error || "" };
      }),
    };
  }
  function notify(s, state, shared = false) {
    for (const [session, peer] of sessions) {
      if (session !== s && (!shared || peer.scope !== state.scope)) continue;
      peer.revision++;
      if (!session.sender.isDestroyed()) session.sender.send("ssh:forward:changed", snapshot(session, peer));
    }
  }
  function activeCount(s) {
    return sessions.get(s)?.active.size || 0;
  }
  function dispose(s) {
    const state = sessions.get(s);
    if (!state) return s.forwardDrafts || [];
    sessions.delete(s);
    for (const forward of state.active.values()) forward.stop();
    state.active.clear();
    return state.temporary;
  }
  async function perform(s, p) {
    const state = stateFor(s);
    if (p.action === "list") return snapshot(s, state);
    const existing = rules(state).find((r) => r.id === p.id);
    if (!existing && (p.id || p.action !== "start")) throw Error("转发规则已失效，请刷新");
    const rule = existing || { id: randomUUID(), ...validate(p.rule || {}) };
    const active = state.active.get(rule.id);
    if (p.action === "start") {
      if (active) throw Error("该规则已启动");
      if (
        !existing &&
        rules(state).some(
          (r) =>
            r.localPort === rule.localPort &&
            r.remoteHost === rule.remoteHost &&
            r.remotePort === rule.remotePort,
        )
      )
        throw Error("已有相同规则，请直接启动");
      const forward = listener(s.conn, rule, () => {
        if (state.active.get(rule.id) !== forward) return;
        if (!forward.listening) state.active.delete(rule.id);
        notify(s, state);
      });
      state.active.set(rule.id, forward);
      try {
        await forward.start();
        if (s.disposed || sessions.get(s) !== state || !forward.listening) throw Error("SSH 连接已变化");
        if (!existing) {
          if (p.save === true) state.db.add(state.scope, rule);
          else state.temporary.push(rule);
        }
      } catch (e) {
        forward.stop();
        if (state.active.get(rule.id) === forward) state.active.delete(rule.id);
        throw e;
      }
    } else if (p.action === "stop") {
      active?.stop();
      state.active.delete(rule.id);
    } else if (p.action === "remove") {
      if ([...sessions.values()].some((peer) => peer.active.has(rule.id)))
        throw Error("请先停止正在使用该规则的转发");
      if (rule.saved) state.db.remove(state.scope, rule.id);
      else state.temporary = state.temporary.filter((r) => r.id !== rule.id);
    } else if (p.action === "open") {
      if (!active?.listening) throw Error("请先启动转发");
      await require("electron").shell.openExternal("http://" + loopback + ":" + rule.localPort + "/");
      return snapshot(s, state);
    } else throw Error("未知的转发操作");
    notify(s, state, !!rule.saved || p.save === true);
    return snapshot(s, state);
  }
  return { perform, dispose, activeCount };
}

let store;
const service = createService(
  () =>
    (store ??= createRuleStore(path.join(require("electron").app.getPath("userData"), "ssh-forwards.json"))),
);
function register(ipcMain, owned) {
  ipcMain.handle("ssh:forward", async ({ sender }, input) => {
    const session = owned(input.sessionId, sender);
    require("./terminalSessionState.cjs").assertTab(session, input.tabId);
    try {
      return await service.perform(session, input);
    } catch (e) {
      return { error: e.message };
    }
  });
}
module.exports = {
  register,
  dispose: service.dispose,
  activeCount: service.activeCount,
  createService,
  createRuleStore,
  validate,
};
