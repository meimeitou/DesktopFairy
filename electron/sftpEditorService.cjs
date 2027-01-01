const { randomUUID, createHash } = require("node:crypto");
const path = require("node:path").posix;
const documents = new Map();
const saving = new Set();
const limit = 1024 * 1024;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function decode(bytes) {
  if (bytes.length > limit) throw Error("在线编辑仅支持 1 MiB 以内的文件");
  const raw = bytes.toString("utf8");
  if (!Buffer.from(raw).equals(bytes) || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(raw))
    throw Error("仅支持 UTF-8 文本，其他文件请下载查看");
  const bom = raw.startsWith("\ufeff");
  const text = raw.slice(Number(bom)).replaceAll("\r\n", "\n");
  const crlf = raw.includes("\r\n");
  return {
    text,
    bom,
    eol: crlf ? "CRLF" : "LF",
    readOnly: text.includes("\r") || (crlf && /(?<!\r)\n/.test(raw)),
    revision: digest(bytes),
  };
}

function encode(base, text) {
  if (base.readOnly || typeof text !== "string" || text.includes("\r")) throw Error("不支持混合换行保存");
  if (text.length > limit) throw Error("在线编辑仅支持 1 MiB 以内的文件");
  const bytes = Buffer.from(
    (base.bom ? "\ufeff" : "") + (base.eol === "CRLF" ? text.replaceAll("\n", "\r\n") : text),
  );
  if (decode(bytes).text !== text) throw Error("文本中存在无法无损保存的字符");
  return bytes;
}

function metadata(st) {
  if (!st.isFile()) throw Error("仅支持普通文件，请勿打开目录或符号链接");
  if (!Number.isSafeInteger(st.size) || st.size < 0 || st.size > limit)
    throw Error("在线编辑仅支持 1 MiB 以内的文件");
  return { mode: st.mode & 0o7777, uid: st.uid, gid: st.gid };
}
function sameAttrs(a, b) {
  return a.uid === b.uid && a.gid === b.gid && a.mode === b.mode;
}
async function snapshot(call, file) {
  const st = await call("lstat", file);
  const attrs = metadata(st);
  if ((await call("realpath", file)) !== file) throw Error("远程路径已变化，请刷新目录");
  const h = await call("open", file, "r");
  const bytes = Buffer.alloc(st.size);
  try {
    for (let offset = 0; offset < bytes.length;) {
      const n = await call("read", h, bytes, offset, Math.min(32768, bytes.length - offset), offset);
      if (!n) throw Error("文件读取不完整，请重试");
      offset += n;
    }
    const end = await call("fstat", h);
    if (!sameAttrs(metadata(end), attrs) || st.size !== end.size || st.mtime !== end.mtime)
      throw Error("读取时文件已变化，请重试");
  } finally {
    await call("close", h);
  }
  return { ...decode(bytes), ...attrs };
}

async function publish(call, doc, text, check) {
  const { file, base } = doc;
  const bytes = encode(base, text);
  if (!Number.isInteger(base.uid) || !Number.isInteger(base.gid) || base.mode & 0o7000)
    throw Error("无法安全保留原文件权限");
  const changed = async () => {
    const latest = await snapshot(call, file);
    if (latest.revision !== base.revision || !sameAttrs(latest, base)) return latest;
  };
  const conflict = await changed();
  if (conflict) return { conflict };
  const tmp = path.join(path.dirname(file), ".desktopfairy-" + randomUUID() + ".part");
  check();
  const h = await call("open", tmp, "wx", 0o600);
  let moved = false;
  try {
    try {
      for (let i = 0; i < bytes.length; i += 32768) {
        check();
        await call("write", h, bytes, i, Math.min(32768, bytes.length - i), i);
      }
      const attrs = await call("fstat", h);
      if (attrs.uid !== base.uid || attrs.gid !== base.gid) await call("fchown", h, base.uid, base.gid);
      await call("fchmod", h, base.mode);
    } finally {
      await call("close", h);
    }
    const staged = await snapshot(call, tmp);
    if (staged.revision !== digest(bytes) || !sameAttrs(staged, base))
      throw Error("暂存文件内容或权限校验失败");
    // SFTP has no compare-and-swap. Keep the last check adjacent to rename.
    const latest = await changed();
    if (latest) return { conflict: latest };
    check();
    doc.publishing = true;
    try {
      await call("ext_openssh_rename", tmp, file);
    } catch (e) {
      throw Error("无法确认原子替换，请核对远端。" + e.message);
    }
    moved = true;
    return { saved: staged };
  } finally {
    if (!moved) await call("unlink", tmp).catch(() => {});
  }
}

function assertWritable(target, file) {
  if (!documents.size || !file) return;
  for (const doc of documents.values()) {
    const same =
      (target.hostId && target.hostId === doc.hostId) ||
      (String(target.remoteHost || target.host).toLowerCase() === doc.host &&
        Number(target.remotePort || target.port || 22) === doc.port);
    if (same && path.normalize(file) === doc.file)
      throw Error("文件已在远程编辑器打开，请使用编辑器中的 Pi 修改或先关闭文件");
  }
}
function disconnect(s) {
  for (const d of documents.values())
    if (d.sessionId === s.sessionId) {
      d.task?.abort();
      d.sessionId = null;
    }
}
function close(doc) {
  doc.task?.abort();
  doc.sender.removeListener("destroyed", doc.cleanup);
  doc.sender.removeListener("render-process-gone", doc.cleanup);
  doc.sender.removeListener("did-navigate", doc.cleanup);
  documents.delete(doc.id);
}
function hasPendingEdits() {
  return Array.from(documents.values()).some((d) => d.dirty || d.publishing);
}

function confirmQuit() {
  if (!hasPendingEdits()) return true;
  return (
    require("electron").dialog.showMessageBoxSync({
      type: "warning",
      message: "有未保存的远程文件",
      detail: "退出后将丢失本地草稿，正在进行的保存可能需要重新核对。",
      buttons: ["取消", "放弃并退出"],
      defaultId: 0,
      cancelId: 0,
    }) === 1
  );
}

function register(ipcMain, service) {
  const { channel, valid } = require("./sftpTransferService.cjs");
  for (const action of ["open", "save", "dirty", "close", "suggest", "cancel"]) {
    ipcMain.handle("sftp:editor:" + action, async ({ sender }, p) => {
      const doc = documents.get(p.documentId);
      try {
        if (
          !p.tabId ||
          (doc ? doc.sender !== sender || doc.tabId !== p.tabId : action !== "open" || p.documentId)
        )
          throw Error("远程文档不属于当前窗口或标签");
        if (action === "dirty") {
          doc.dirty = !!p.dirty;
          return {};
        }
        if (action === "close") {
          close(doc);
          return {};
        }
        if (action === "cancel") {
          if (doc.generation && doc.generation === p.generation) doc.task?.abort();
          return {};
        }
        const owned = () => require("./sshService.cjs").getOwnedSession(p.sessionId, sender);
        const s = owned();
        if (
          s.tabId !== p.tabId ||
          (doc && (s.editorIdentity !== doc.identity || (action !== "open" && s.sessionId !== doc.sessionId)))
        )
          throw Error("SSH 连接已变化，请重新核对主机");
        const grant = p.grant;
        if (action !== "open" && grant !== doc.grant) throw Error("文件权限已变化，请重新打开");
        const { requireGrant } = require("./sftpAccess.cjs");
        requireGrant(s, grant);
        if (doc?.task) throw Error("请等待当前操作完成");
        const task = new AbortController();
        const check = () => {
          task.signal.throwIfAborted();
          requireGrant(s, grant);
          if (owned() !== s || (doc && !documents.has(doc.id))) throw Error("会话已失效");
        };
        if (doc) doc.task = task;
        try {
          if (action === "open") {
            const file = p.file;
            if (!valid(file) || path.normalize(file) !== file || file.endsWith("/"))
              throw Error("无效的远程文件路径");
            const base = await channel(s, task.signal, (call) => snapshot(call, file), grant);
            check();
            const current = [...documents.values()].find((d) => d.tabId === s.tabId && d.sender === sender);
            if (current !== doc) throw Error("当前文档已变化");
            const id = doc?.file === file && doc.grant === grant ? doc.id : randomUUID();
            const next = {
              id,
              file,
              base,
              grant,
              identity: s.editorIdentity,
              sessionId: s.sessionId,
              tabId: s.tabId,
              sender,
              hostId: s.savedHostId,
              host: String(s.remoteHost).toLowerCase(),
              port: Number(s.remotePort),
              dirty: doc?.dirty && doc.file === file,
            };
            next.cleanup = () => close(next);
            if (doc) close(doc);
            documents.set(id, next);
            sender.once("destroyed", next.cleanup);
            sender.once("render-process-gone", next.cleanup);
            sender.once("did-navigate", next.cleanup);
            return { id, file, base };
          }
          if (action === "suggest") {
            if (grant) throw Error("管理员文件不可发送给 Pi");
            if (!p.generation || !p.topicId || service.getTopic(p.topicId)?.terminalTabId !== s.tabId)
              throw Error("请使用当前终端绑定的对话");
            doc.generation = p.generation;
            const result = await require("./ai/remoteFileSuggestion.cjs").suggest(service, doc.file, p, task);
            check();
            return result;
          }
          if (grant) {
            const { dialog, BrowserWindow } = require("electron");
            const answer = await dialog.showMessageBox(BrowserWindow.fromWebContents(sender), {
              type: "warning",
              buttons: ["取消", "保存"],
              defaultId: 0,
              cancelId: 0,
              message: "以 root 身份保存远程文件？",
              detail: s.remoteUser + "@" + s.remoteHost + ":" + s.remotePort + "\n" + doc.file,
            });
            if (answer.response !== 1) return {};
            check();
          }
          if (p.revision !== doc.base.revision) return { conflict: doc.base };
          const key = JSON.stringify([doc.host, doc.port, doc.file]);
          if (saving.has(key)) throw Error("另一个标签正在保存此文件");
          saving.add(key);
          let result;
          try {
            result = await channel(s, task.signal, (call) => publish(call, doc, p.text, check), grant);
          } finally {
            saving.delete(key);
          }
          check();
          if (result.saved) doc.base = result.saved;
          return result;
        } finally {
          if (doc) {
            delete doc.task;
            delete doc.publishing;
            delete doc.generation;
          }
        }
      } catch (e) {
        return {
          error:
            e.code === 2
              ? "远程文件不存在，请保留草稿并核对路径"
              : e.code === 3
                ? "权限不足，无法访问文件或保留权限"
                : e.message || "远程文件操作失败",
        };
      }
    });
  }
}
module.exports = {
  register,
  disconnect,
  assertWritable,
  confirmQuit,
  hasPendingEdits,
  decode,
  encode,
  publish,
  hasOpenFiles: () => documents.size > 0,
};
