const { randomUUID, createHash } = require("node:crypto");
const { assertSingleLine, redact } = require("./terminalCommandText.cjs");

// The renderer never picks the storage scope. Even a saved host can be edited
// to point at a different endpoint between sessions.
function scope(session) {
  if (!session.remoteHost) {
    if (session.sessionId?.startsWith("ssh_")) throw Error("无法确认主机");
    return { host: "local", label: "本机" };
  }
  const { remoteUser, remoteHost, remotePort = 22, editorIdentity } = session;
  const target = JSON.stringify([remoteUser, remoteHost, remotePort, editorIdentity]);
  return {
    host: createHash("sha256").update(target).digest("hex"),
    label: remoteUser + "@" + remoteHost + ":" + remotePort,
  };
}
function usable(row) {
  if (row.commandCompleteness !== "complete" || row.status !== "exited") return false;
  try {
    assertSingleLine(row.command);
    return true;
  } catch {
    return false;
  }
}
function entry(row, target) {
  return { ...target, command: row.command, source: row.source, exitCode: row.exitCode, time: row.startedAt };
}
const key = (host, command) => JSON.stringify([host, command]);

function createStore(db, storage) {
  db.exec(`CREATE TABLE IF NOT EXISTS commands(id TEXT PRIMARY KEY, value BLOB NOT NULL);
          CREATE TABLE IF NOT EXISTS preferences(enabled INTEGER NOT NULL);`);
  let enabled = !!db.prepare("SELECT enabled FROM preferences").get()?.enabled;
  const records = new Map();
  let loaded = false;
  const remove = db.prepare("DELETE FROM commands WHERE id=?");
  const save = db.prepare("INSERT OR REPLACE INTO commands(id,value) VALUES(?,?)");
  async function unlock() {
    if (
      !(await storage.isAsyncEncryptionAvailable()) ||
      storage.getSelectedStorageBackend?.() === "basic_text"
    )
      throw Error("系统加密不可用，无法保存命令");
    if (loaded) return;
    try {
      const rows = db.prepare("SELECT id,value FROM commands ORDER BY rowid").all();
      for (let start = 0; start < rows.length; start += 64) {
        const chunk = rows.slice(start, start + 64);
        const values = await Promise.all(chunk.map((r) => storage.decryptStringAsync(Buffer.from(r.value))));
        chunk.forEach((row, i) => records.set(row.id, { ...JSON.parse(values[i].result), id: row.id }));
      }
      loaded = true;
    } catch {
      records.clear();
      throw Error("无法解密命令库，请检查系统钥匙串");
    }
  }
  async function update(ids, info) {
    const value = info && (await storage.encryptStringAsync(JSON.stringify(info)));
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const id of ids) remove.run(id);
      if (info) save.run(info.id, value);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    for (const id of ids) records.delete(id);
    if (info) records.set(info.id, info);
  }
  async function remember(session, row) {
    if (!enabled || row.trustedEnd === false || !usable(row)) return;
    await unlock();
    const data = entry(row, scope(session));
    const all = [],
      same = [];
    let previous;
    for (const item of records.values()) {
      if (item.favorite) continue;
      all.push(item.id);
      if (item.host === data.host) {
        same.push(item.id);
        if (item.command === data.command) previous = item;
      }
    }
    const ids = previous
      ? [previous.id]
      : same.length >= 500
        ? [same[0]]
        : all.length >= 5000
          ? [all[0]]
          : [];
    await update(ids, { ...data, id: randomUUID(), count: (previous?.count || 0) + 1 });
  }
  async function favorite(session, input) {
    await unlock();
    const command = assertSingleLine(input.command);
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (name.length > 80) throw Error("收藏名称过长");
    if (name) assertSingleLine(name);
    const current = scope(session);
    const old = input.id && records.get(input.id);
    if (input.id && !old?.favorite) throw Error("收藏已变化，请刷新");
    const target = input.global
      ? { host: null, label: "全部主机" }
      : old?.host
        ? { host: old.host, label: old.label }
        : current;
    const favorites = [...records.values()].filter((r) => r.favorite);
    if (!old && favorites.length >= 200) throw Error("最多收藏 200 条命令");
    if (favorites.some((r) => r.host === target.host && r.command === command && r !== old))
      throw Error("该范围已收藏此命令");
    await update(old ? [old.id] : [], {
      ...target,
      id: randomUUID(),
      name,
      command,
      favorite: true,
      time: Date.now(),
    });
  }
  async function configure(value) {
    if (typeof value !== "boolean") throw Error("无效的历史设置");
    if (value) {
      await unlock();
      await storage.decryptStringAsync(await storage.encryptStringAsync("check"));
    }
    db.prepare("INSERT OR REPLACE INTO preferences(rowid,enabled) VALUES(1,?)").run(Number(value));
    enabled = value;
  }
  async function list() {
    await unlock();
    return [...records.values()];
  }
  function resolve(id) {
    const row = records.get(id);
    if (!row) throw Error("命令已变化，请重新选择");
    assertSingleLine(row.command);
    return row;
  }
  return {
    remember,
    configure,
    favorite,
    list,
    resolve,
    remove: (ids) => update(ids),
    get enabled() {
      return enabled;
    },
  };
}

let instance, recordError;
function store(write = false) {
  if (instance) return instance;
  const { app, safeStorage } = require("electron");
  const file = require("node:path").join(app.getPath("userData"), "terminal-commands.db");
  if (!write && !require("node:fs").existsSync(file)) return;
  const Database = require("better-sqlite3");
  instance = createStore(new Database(file), safeStorage);
  return instance;
}
// Serialize reads and writes around asynchronous Keychain calls. Never wait on
// this queue from the PTY output handler or retain command output in it.
let tail = Promise.resolve();
function enqueue(task) {
  const next = tail.then(task);
  tail = next.catch(() => {});
  return next;
}
const sessions = new Set();
function attach(s) {
  if (process.versions.electron && s.tabId) sessions.add(s);
}
function detach(s) {
  sessions.delete(s);
}
function finished(s, row) {
  if (!sessions.has(s) || row.trustedEnd === false || !usable(row)) return;
  const { command, commandCompleteness, status, source, exitCode, startedAt } = row;
  void enqueue(async () => {
    try {
      await store()?.remember(s, { command, commandCompleteness, status, source, exitCode, startedAt });
      recordError = undefined;
    } catch {
      recordError = "命令历史保存失败，请检查钥匙串和磁盘空间";
    }
  });
}

// Deleting history never destroys the independent 20-block diagnosis buffer.
const hidden = new WeakSet();
function liveRows(s) {
  return s.commandHistory
    .snapshot(true)
    .recent.map((r) => s.commandHistory.get(r.commandId))
    .filter((r) => r && !hidden.has(r));
}
function search(s, p, records) {
  const target = scope(s);
  const needle = String(p.query || "")
    .slice(0, 2048)
    .toLowerCase()
    .trim()
    .split(/\s+/);
  const rows = new Map();
  const favorites = new Map();
  for (const r of records) {
    if (r.favorite) favorites.set(key(r.host, r.command), r.id);
    if (!!r.favorite !== !!p.favorites || (!p.all && r.host && r.host !== target.host)) continue;
    rows.set(key(r.host, r.command), { ...r });
  }
  if (!p.favorites) {
    for (const row of liveRows(s).reverse()) {
      const safe = usable(row);
      const command = safe ? row.command : redact(row.command || "") || "命令内容不可用";
      const k = safe ? key(target.host, command) : row.commandId;
      const saved = rows.get(k);
      if (saved && saved.time > row.startedAt) continue;
      rows.set(k, { ...saved, ...entry(row, target), command, commandId: row.commandId, blocked: !safe });
    }
  }
  const matches = [];
  for (const r of rows.values()) {
    const haystack = [r.command, r.name, r.label].join(" ").toLowerCase();
    if (!needle.every((w) => haystack.includes(w))) continue;
    const { host, ...item } = r;
    matches.push({
      ...item,
      foreign: !!host && host !== target.host,
      global: host === null,
      star: favorites.get(key(host, r.command)) || favorites.get(key(null, r.command)),
    });
  }
  matches.sort((a, b) => b.time - a.time);
  const start = Math.max(0, Math.trunc(p.offset) || 0);
  return {
    target: target.label,
    epoch: s.inputEpoch || 0,
    total: matches.length,
    rows: matches.slice(start, start + 60),
  };
}
function library(s, p, check) {
  return enqueue(async () => {
    check();
    const result = await perform(s, p);
    check();
    if (s.control.state() === "password") throw Error("请先完成密码输入");
    return result;
  });
}
async function perform(s, p) {
  if (s.control.state() === "password") throw Error("请先完成密码输入");
  if (p.action === "list") {
    let data = [],
      error = recordError;
    try {
      data = (await store()?.list()) || [];
    } catch {
      error = "命令库不可用，请检查系统加密和磁盘权限";
    }
    return { ...search(s, p, data), enabled: !!instance?.enabled, error };
  }
  if (p.action === "configure") return store(true).configure(p.enabled);
  if (p.action === "favorite") return store(true).favorite(s, p);
  const current = scope(s);
  const db = store();
  if (p.action === "clear") {
    const ids = ((await db?.list()) || [])
      .filter((r) => !r.favorite && (p.all || r.host === current.host))
      .map((r) => r.id);
    await db?.remove(ids);
    for (const active of sessions)
      if (p.all || scope(active).host === current.host) {
        for (const r of liveRows(active)) hidden.add(r);
      }
    return;
  }
  if (p.action === "remove") {
    const item = p.id && db?.resolve(p.id);
    const live = p.commandId && liveRows(s).find((r) => r.commandId === p.commandId);
    if (!item && !live) throw Error("命令已失效");
    if (item) await db.remove([item.id]);
    if (!item?.favorite)
      for (const active of sessions) {
        if (item ? scope(active).host !== item.host : active !== s) continue;
        for (const r of liveRows(active))
          if (r === live || r.command === (item?.command || live?.command)) hidden.add(r);
      }
    return;
  }
  throw Error("未知命令操作");
}
function resolveStored(s, p) {
  const item = store()?.resolve(p.storedId);
  if (!item) throw Error("记录已失效");
  if (item.host && item.host !== scope(s).host && p.confirmFrom !== item.label)
    throw Error("请确认来源和目标主机");
  return item.command;
}
module.exports = { attach, detach, createStore, scope, search, library, finished, resolveStored };
