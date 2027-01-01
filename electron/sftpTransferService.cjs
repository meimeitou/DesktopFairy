const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");
const { posix } = path;
const windows = process.platform === "win32" ? require("./windowsPaths.cjs") : null;
const access = require("./sftpAccess.cjs");
const MAX_QUEUE = 100;
const { randomUUID } = require("node:crypto");

const active = (t) => ["queued", "running", "conflict", "publishing"].includes(t.status);
const same = (a, b) =>
  a?.size === b?.size &&
  a?.mtime === b?.mtime &&
  a?.mode === b?.mode &&
  a?.ino === b?.ino &&
  a?.uid === b?.uid &&
  a?.gid === b?.gid;
const message = (e) =>
  e.code === 3 || e.code === "EACCES"
    ? "没有读写权限，请检查目录"
    : e.code === 2
      ? "远程文件或目录不存在"
      : e.message;
const valid = (p) => typeof p === "string" && p.startsWith("/") && !/[\x00-\x1f\x7f]/.test(p);
async function existing(read) {
  try {
    return await read();
  } catch (e) {
    if (e.code !== 2 && e.code !== "ENOENT") throw e;
  }
}
function entry(stat) {
  if (!stat.isDirectory()) return stamp(stat);
  return { dir: true, size: 0, mode: stat.mode, mtime: stat.mtimeMs ?? stat.mtime, ino: stat.ino };
}
function stamp(stat) {
  if (!stat.isFile()) throw Error("仅支持普通文件，不支持目录或符号链接");
  return {
    uid: stat.uid,
    gid: stat.gid,
    size: stat.size,
    mode: stat.mode,
    mtime: stat.mtimeMs ?? stat.mtime,
    ino: stat.ino,
  };
}
function check(signal) {
  signal.throwIfAborted();
}

// Ordinary operations own a subsystem. Elevated operations share only the
// explicitly authorized exec channel, whose lifetime is managed by sftpAccess.
async function channel(session, signal, work, grant) {
  const lease = access.acquire(session, grant);
  let sftp,
    pending,
    timer,
    ended = false;
  let reset,
    timedOut = false;
  const stop = () => {
    if (lease) {
      if (timedOut && session.files.access?.id === grant) access.revoke(session, "管理员 SFTP 通道超时");
      lease.release();
      return;
    }
    try {
      sftp?.end();
    } catch {}
  };
  try {
    return await new Promise((resolve, reject) => {
      reset = () => {
        if (ended) return;
        clearTimeout(timer);
        timer = setTimeout(
          () => {
            timedOut = true;
            reject(signal.aborted ? signal.reason : Error("SFTP 30 秒无响应"));
          },
          signal.aborted ? 1200 : 30000,
        );
      };
      signal.addEventListener("abort", reset, { once: true });
      reset();
      const opened = (err, s) => {
        if (err) return reject(Error("无法打开 SFTP 通道，请检查服务器配置或通道限制"));
        if (ended) {
          s.end();
          return;
        }
        sftp = s;
        if (!lease) {
          s.on("error", reject);
          s.once("close", () => reject(Error("SFTP 通道已关闭")));
        }
        const call = async (method, ...args) => {
          if (ended) throw Error("通道已关闭");
          if (lease) access.requireGrant(session, grant);
          reset();
          // ssh2 may never invoke the outstanding callback on transport loss.
          // Wake the serial copy loop so its finally block closes the local fd.
          try {
            return await new Promise((ok, fail) => {
              pending = fail;
              s[method](...args, (error, result) => (error ? fail(error) : ok(result)));
            });
          } finally {
            pending = undefined;
            if (!ended) reset();
          }
        };
        if (signal.aborted) reject(signal.reason);
        else work(call).then(resolve, reject);
      };
      if (lease) opened(null, lease.client);
      else session.conn.sftp(opened);
    });
  } finally {
    ended = true;
    pending?.(Error("SFTP 通道已关闭"));
    clearTimeout(timer);
    signal.removeEventListener("abort", reset);
    stop();
  }
}
async function directory(call, p) {
  if (p && !valid(p)) throw Error("请输入远程绝对路径");
  const resolved = await call("realpath", p || ".");
  if (!valid(resolved) || !(await call("stat", resolved)).isDirectory()) throw Error("目标不是有效目录");
  return resolved;
}
function hostLabel(s) {
  return s.remoteUser + "@" + s.remoteHost + ":" + s.remotePort;
}
function snapshot(s) {
  return s.files.jobs.map((j) => ({ ...j.info, host: hostLabel(s), sessionId: s.sessionId, tabId: s.tabId }));
}
function notify(s) {
  if (!s.files.closed && !s.sender.isDestroyed())
    s.sender.send("sftp:progress", { sessionId: s.sessionId, jobs: snapshot(s) });
}
function dispose(s) {
  const state = s.files;
  if (!state) return [];
  state.closed = true;
  access.revoke(s);
  state.picks.clear();
  for (const job of state.jobs) {
    if (active(job.info)) {
      job.abort?.abort();
      Object.assign(job.info, {
        status: "failed",
        error: job.info.status === "publishing" ? "连接中断，请核对目标文件" : "连接中断，请重试",
      });
    }
  }
  return state.jobs
    .filter((j) => !j.grant && j.info.status === "failed")
    .map(({ info, local, original, source, partial, destination, initialLocal, grouped, cleanup }) => ({
      initialLocal,
      grouped,
      cleanup,
      destination,
      info: { ...info },
      local,
      original,
      source,
      partial,
    }));
}
function add(s, local, remotePath, direction, source, destination, grant) {
  const info = {
    id: randomUUID(),
    direction,
    elevated: !!grant,
    remotePath,
    fileName: path.basename(local),
    folder: !!source.dir,
    total: source.size,
    bytes: 0,
    speed: 0,
    status: "queued",
  };
  s.files.jobs.push({ grant, info, source, local, initialLocal: local, original: remotePath, destination });
}
async function copyFile(s, call, t, signal, file, remote, source, expected, created) {
  const up = t.direction === "upload";
  let fd, handle;
  try {
    const remoteStat = (p) => call("lstat", p);
    if (!up && !same(source, stamp(await remoteStat(remote)))) throw Error("远程文件已变化，请重新下载");
    fd = await fs.open(file, up ? constants.O_RDONLY | constants.O_NOFOLLOW : "wx", 0o600);
    if (!up) created();
    if (up && !same(source, stamp(await fd.stat()))) throw Error("本地文件已变化，请重新选择");
    check(signal);
    handle = await call("open", remote, up ? "wx" : "r", { mode: 0o600 });
    if (up) created();

    const buf = Buffer.alloc(64 * 1024);
    let last = Date.now(),
      previous = t.bytes;
    let offset = 0;
    while (offset < source.size) {
      check(signal);
      const n = Math.min(buf.length, source.size - offset);
      const count = up
        ? (await fd.read(buf, 0, n, offset)).bytesRead
        : await call("read", handle, buf, 0, n, offset);
      if (!count) throw Error("源文件提前结束");
      check(signal);
      if (up) await call("write", handle, buf, 0, count, offset);
      else if ((await fd.write(buf, 0, count, offset)).bytesWritten !== count) throw Error("本地写入不完整");
      t.bytes += count;
      offset += count;
      const now = Date.now();
      if (now - last >= 200) {
        t.speed = Math.round(((t.bytes - previous) * 1000) / (now - last));
        previous = t.bytes;
        last = now;
        notify(s);
      }
    }
    if (!same(source, stamp(up ? await fd.stat() : await call("fstat", handle)))) throw Error("源文件已变化");
    if ((up ? await call("fstat", handle) : await fd.stat()).size !== source.size)
      throw Error("文件大小校验失败");
    if (expected) {
      if (up) {
        if (t.elevated) {
          if (!Number.isInteger(expected.uid) || !Number.isInteger(expected.gid) || expected.mode & 0o7000)
            throw Error("无法安全保留原文件权限");
          await call("fchown", handle, expected.uid, expected.gid);
        }
        await call("fchmod", handle, expected.mode & 0o777);
      } else await fd.chmod(expected.mode & 0o777);
    }
    if (!up) await fd.sync();
    await call("close", handle);
    handle = null;
    await fd.close();
    fd = null;
  } finally {
    if (fd) await fd.close().catch(() => {});
    if (handle) await call("close", handle).catch(() => {});
  }
}
// Stage one top-level tree. Never descend into links or merge into a pre-existing folder.
async function transferFolder(s, job, signal, call, dest) {
  const { info: t, local } = job;
  const up = t.direction === "upload";
  const src = up ? local : t.remotePath;
  const target = up ? t.remotePath : local;
  // Manifest keys are always POSIX relative paths. Only join them to the
  // local filesystem with the client's native path implementation.
  const sourcePath = up ? path : posix;
  const targetPath = up ? posix : path;
  const temp = targetPath.join(targetPath.dirname(target), ".desktopfairy-" + randomUUID() + ".part");
  const stat = (p) => (up ? fs.lstat(p) : call("lstat", p));
  const manifest = [];
  t.total = 0;
  t.scanning = true;
  notify(s);
  async function scan(rel, depth) {
    check(signal);
    if (depth > 128 || manifest.length >= 100000) throw Error("目录超过 128 层或 10 万项，请拆分后传输");
    const full = sourcePath.join(src, rel);
    const meta = await stat(full);
    if (!meta.isDirectory() && !meta.isFile()) throw Error("不支持符号链接或特殊文件：" + rel);
    const source = entry(meta);
    if (!rel && !same(source, job.source)) throw Error("源目录已变化，请重新选择");
    manifest.push({ rel, source });
    if (!source.dir) {
      t.total += source.size;
      return;
    }
    const names = up ? await fs.readdir(full) : (await call("readdir", full)).map((e) => e.filename);
    if (!up && windows) windows.checkDownloadNames(names.filter(name => name !== "." && name !== ".."));
    for (const name of names) {
      if (name === "." || name === "..") continue;
      if (!name || name.includes("/") || !valid("/" + name)) throw Error("无效文件名");
      await scan(posix.join(rel, name), depth + 1);
    }
  }
  // Only remove paths created by this job, children before parents.
  const cleanup = async () => {
    while (job.cleanup?.length) {
      const { file, dir } = job.cleanup.at(-1);
      await existing(() =>
        up ? call(dir ? "rmdir" : "unlink", file) : dir ? fs.rmdir(file) : fs.unlink(file),
      );
      job.cleanup.pop();
    }
  };
  await cleanup();
  try {
    await scan("", 0);
  } finally {
    t.scanning = false;
  }
  check(signal);
  job.cleanup = [];
  notify(s);
  try {
    for (const { rel, source } of manifest) {
      check(signal);
      const origin = sourcePath.join(src, rel);
      const file = targetPath.join(temp, rel);
      if (!up && windows && rel && !file.startsWith(temp + path.sep)) throw Error("下载路径超出目标目录");
      if (!same(source, entry(await stat(origin)))) throw Error("源项目已变化：" + rel);
      if (source.dir) {
        if (up) await call("mkdir", file, { mode: 0o700 });
        else await fs.mkdir(file, { mode: 0o700 });
        job.cleanup.push({ file, dir: true });
      } else {
        await copyFile(s, call, t, signal, up ? origin : file, up ? file : origin, source, null, () =>
          job.cleanup.push({ file }),
        );
      }
    }
    // Catch additions and removals during the copy before publishing the tree.
    for (const { rel, source } of manifest) {
      check(signal);
      if (source.dir && !same(source, entry(await stat(sourcePath.join(src, rel)))))
        throw Error("复制期间目录已变化，请重新选择");
    }
    if (await dest()) throw Error("目标已变化，请重试");
    check(signal);
    t.status = "publishing";
    notify(s);
    if (up) await call("rename", temp, target);
    else await fs.rename(temp, target);
    delete job.cleanup;
  } finally {
    if (job.cleanup) await cleanup().catch(() => {});
  }
}
async function transfer(s, job, signal) {
  const { info: t, source } = job;
  const up = t.direction === "upload";
  await channel(
    s,
    signal,
    async (call) => {
      const remoteStat = (p) => call("lstat", p);
      const dest = () => existing(() => (up ? remoteStat(t.remotePath) : fs.lstat(job.local)));
      const before = await dest();
      const protectedTarget = source.dir || job.grouped || (before && !before.isFile());
      t.noReplace = !!protectedTarget;
      if (before && job.choice === "keep") {
        const initial = up ? job.original : job.initialLocal;
        const destinationPath = up ? posix : path;
        const { dir, base, name, ext } = destinationPath.parse(initial);
        for (let i = 1; i <= 1000; i++) {
          check(signal);
          const next = destinationPath.join(dir, (source.dir ? base : name) + " (" + i + ")" + (source.dir ? "" : ext));
          if (up) t.remotePath = next;
          else job.local = next;
          if (!(await dest())) {
            if (windows && !up) t.fileName = path.basename(next);
            break;
          }
          if (i === 1000) throw Error("同名项目过多");
        }
      } else if (
        before &&
        (protectedTarget || (up && (job.choice !== "replace" || !same(job.destination, stamp(before)))))
      ) {
        if (!protectedTarget) job.destination = stamp(before);
        t.existing = before.size;
        t.status = "conflict";
        return;
      } else if (!up && !same(job.destination, before && stamp(before)))
        throw Error("本地目标已变化，请重新选择下载位置");
      if (source.dir) return transferFolder(s, job, signal, call, dest);
      if (up) require("./sftpEditorService.cjs").assertWritable(s, t.remotePath);
      const local = job.local;
      const expected = before && job.choice !== "keep" ? stamp(before) : undefined;
      const tmp = ".desktopfairy-" + randomUUID() + ".part";
      const remote = up ? posix.join(posix.dirname(t.remotePath), tmp) : t.remotePath;
      const file = up ? local : path.join(path.dirname(local), tmp);
      let created = false,
        done = false;
      const remove = () => (up ? call("unlink", remote) : fs.unlink(file));
      try {
        check(signal);
        if (job.partial) {
          const old = job.partial;
          await existing(() => (up ? call("unlink", old) : fs.unlink(old)));
          delete job.partial;
        }
        await copyFile(s, call, t, signal, file, remote, source, expected, () => {
          created = true;
          job.partial = up ? remote : file;
        });
        const current = await dest();
        if (!same(expected, current && stamp(current))) throw Error("目标文件已变化，请重试");
        check(signal);
        t.status = "publishing";
        notify(s);
        if (up) {
          require("./sftpEditorService.cjs").assertWritable(s, t.remotePath);
          if (expected) {
            try {
              await call("ext_openssh_rename", remote, t.remotePath);
            } catch (e) {
              throw Error("无法原子覆盖，请核对目标或选择保留两者。" + e.message);
            }
          } else await call("rename", remote, t.remotePath);
        } else if (expected) await fs.rename(file, local);
        else if (windows) await require("./windowsDownload.cjs").publishNewDownload(file, local);
        else {
          await fs.link(file, local);
          await fs.unlink(file);
        }
        done = true;
        delete job.partial;
      } finally {
        if (created && !done)
          await remove().then(
            () => delete job.partial,
            () => {},
          );
      }
    },
    job.grant,
  );
}
async function pump(s) {
  const state = s.files;
  notify(s);
  if (state.busy || state.closed) return;
  state.busy = true;
  try {
    while (!state.closed) {
      const j = state.jobs.find((j) => active(j.info));
      if (!j || j.info.status === "conflict") break;
      const t = j.info;
      Object.assign(t, { bytes: 0, speed: 0, status: "running", error: undefined });
      j.abort = new AbortController();
      notify(s);
      try {
        await transfer(s, j, j.abort.signal);
        check(j.abort.signal);
        if (t.status !== "conflict") t.status = "completed";
      } catch (e) {
        t.status = j.abort.signal.aborted ? "cancelled" : "failed";
        t.error = message(e);
      } finally {
        delete j.abort;
      }
      if (t.status === "conflict" && j.batch?.policy && !(t.noReplace && j.batch.policy === "replace"))
        choose(j, j.batch.policy);
      notify(s);
    }
  } finally {
    state.busy = false;
  }
}
function choose(j, choice) {
  if (!["keep", "replace", "skip"].includes(choice)) throw Error("请选择冲突处理方式");
  if (j.info.noReplace && choice === "replace") throw Error("不能覆盖此项目");
  j.choice = choice;
  j.info.status = choice === "skip" ? "cancelled" : "queued";
}
function register(ipcMain) {
  const { dialog, BrowserWindow } = require("electron");
  const handle = (name, fn) =>
    ipcMain.handle("sftp:" + name, async ({ sender }, p) => {
      const s = require("./sshService.cjs").getOwnedSession(p.sessionId, sender);
      if (!s.tabId || s.tabId !== p.tabId) throw Error("终端已切换");
      s.files ??= { jobs: [], picks: new Map() };
      const state = s.files;
      const guard = () => {
        if (state.closed) throw Error("SSH 已断开");
        if (name !== "access") access.requireGrant(s, p.grant);
      };
      guard();
      state.jobs = state.jobs.filter((j, i, a) => active(j.info) || i >= a.length - 100);
      return fn(s, p, guard);
    });
  const parent = (s) => BrowserWindow.fromWebContents(s.sender);
  handle("access", async (s, p) => {
    try {
      return await access.change(
        s,
        p,
        async () => {
          const result = await dialog.showMessageBox(parent(s), {
            type: "warning",
            buttons: ["取消", "开启提权"],
            defaultId: 0,
            cancelId: 0,
            message: "以 root 身份访问远程文件？",
            detail:
              hostLabel(s) +
              "\n仅当前标签的 SFTP 可读写和删除系统文件。终端与 Pi 权限不变。关闭文件侧栏、断线或空闲 5 分钟后失效。",
          });
          return result.response === 1;
        },
        active,
      );
    } catch (error) {
      return { error: error.message };
    }
  });
  handle("transfers", (s) => snapshot(s));
  if (windows) handle("reveal", async (s, { id }, guard) => {
    const job = s.files.jobs.find(j => j.info.id === id);
    if (job?.info.direction !== "download" || job.info.status !== "completed") throw Error("请选择已完成的下载");
    const stat = await existing(() => fs.lstat(job.local));
    if (!stat || !(job.info.folder ? stat.isDirectory() : stat.isFile())) throw Error("下载项目已移动或删除");
    guard();
    require("electron").shell.showItemInFolder(job.local);
  });
  handle("list", (s, { dir, home, fromShell, grant }) =>
    channel(
      s,
      new AbortController().signal,
      async (call) => {
        const cwd = dir || (!grant && !home && s.commandHistory?.trustedCwd);
        if (fromShell && !cwd) throw Error("终端尚未报告工作目录");
        let folder;
        try {
          folder = await directory(call, cwd);
        } catch (e) {
          if (dir || fromShell) throw e;
          folder = await directory(call);
        }
        const entries = (await call("readdir", folder))
          .filter(
            (e) =>
              e.filename &&
              ![".", ".."].includes(e.filename) &&
              !e.filename.includes("/") &&
              valid("/" + e.filename) &&
              (e.attrs.isFile() || e.attrs.isDirectory()),
          )
          .map((e) => ({
            name: e.filename,
            dir: e.attrs.isDirectory(),
            size: e.attrs.size,
            mtime: e.attrs.mtime,
          }));
        return { folder, entries, host: hostLabel(s) };
      },
      grant,
    ),
  );
  handle("delete", async (s, { folder, items, grant }, guard) => {
    if (
      !valid(folder) ||
      posix.resolve(folder) !== folder ||
      !Array.isArray(items) ||
      !items.length ||
      items.length > MAX_QUEUE
    )
      throw Error("请选择 1 至 100 个项目");
    const targets = items.map(({ name, dir, size, mtime }) => {
      if (
        typeof name !== "string" ||
        !name ||
        name === "." ||
        name === ".." ||
        name.includes("/") ||
        !valid("/" + name)
      )
        throw Error("无效的远程文件名");
      return { file: posix.join(folder, name), dir, size, mtime };
    });
    const checkTarget = async (call, { file, dir, size, mtime }) => {
      guard();
      require("./sftpEditorService.cjs").assertWritable(s, file);
      const attrs = await call("lstat", file);
      if (!(dir ? attrs.isDirectory() : attrs.isFile()) || size !== attrs.size || mtime !== attrs.mtime)
        throw Error("远程项目已变化，请刷新后重试");
      if (
        s.files.jobs.some(
          (j) =>
            active(j.info) &&
            (j.info.remotePath === file ||
              j.info.remotePath.startsWith(file + "/") ||
              file.startsWith(j.info.remotePath + "/")),
        )
      )
        throw Error("项目正在传输，请稍后重试");
      guard();
    };
    const result = await dialog.showMessageBox(parent(s), {
      type: "warning",
      buttons: ["取消", "永久删除"],
      defaultId: 0,
      cancelId: 0,
      message: targets.length === 1 ? "删除远程项目？" : "删除 " + targets.length + " 个远程项目？",
      detail:
        hostLabel(s) +
        (grant ? " · root" : "") +
        "\n删除后无法撤销，不会进入本机废纸篓。仅可删除文件和空目录。\n\n" +
        targets.map((t) => t.file).join("\n"),
    });
    if (result.response !== 1) return;
    guard();
    return channel(
      s,
      new AbortController().signal,
      async (call) => {
        if ((await directory(call, folder)) !== folder) throw Error("远程目录已变化，请刷新后重试");
        const failed = [];
        for (const target of targets) {
          try {
            await checkTarget(call, target);
            require("./sftpEditorService.cjs").assertWritable(s, target.file);
            await call(target.dir ? "rmdir" : "unlink", target.file);
          } catch (error) {
            guard();
            failed.push(
              target.file + "：" + (target.dir && error.code === 4 ? "目录非空或不可删除" : message(error)),
            );
          }
        }
        return { failed };
      },
      grant,
    );
  });
  handle("select", async (s, { paths, grant, directory }, guard) => {
    const selected =
      paths ??
      (
        await dialog.showOpenDialog(parent(s), {
          properties: windows
            ? [directory ? "openDirectory" : "openFile", "multiSelections"]
            : ["openFile", "openDirectory", "multiSelections"],
        })
      ).filePaths;
    if (!selected.length) return;
    if (selected.length > MAX_QUEUE) throw Error("每次最多选择 100 个文件");
    const items = await Promise.all(
      selected.map(async (local) => {
        if (windows ? !windows.absoluteWindowsPath(local) : !valid(local)) throw Error("文件路径无效");
        if (windows) local = path.normalize(local);
        if (local === path.parse(local).root) throw Error("不能上传根目录");
        return { local, source: entry(await fs.lstat(local)) };
      }),
    );
    guard();
    s.files.picks.clear();
    const token = randomUUID();
    s.files.picks.set(token, { items, grant });
    return {
      token,
      items: items.map((i) => ({ name: path.basename(i.local), size: i.source.size, dir: !!i.source.dir })),
    };
  });
  handle("upload", async (s, { token, dir, grant }, guard) => {
    if (!valid(dir)) throw Error("请输入目标绝对路径");
    const folder = await channel(s, new AbortController().signal, (call) => directory(call, dir), grant);
    guard();
    const pick = s.files.picks.get(token);
    const items = pick?.items;
    if (!items || pick.grant !== grant) throw Error("请重新选择文件");
    if (s.files.jobs.filter((j) => active(j.info)).length + items.length > MAX_QUEUE)
      throw Error("最多同时排队 100 个文件，请稍后重试");
    if (grant) {
      const result = await dialog.showMessageBox(parent(s), {
        type: "warning",
        buttons: ["取消", "上传"],
        defaultId: 0,
        cancelId: 0,
        message: "以 root 身份上传到远程目录？",
        detail: hostLabel(s) + "\n" + folder + "\n" + items.map((i) => path.basename(i.local)).join("\n"),
      });
      guard();
      if (result.response !== 1) return { cancelled: true };
      if (s.files.picks.get(token) !== pick) throw Error("请重新选择文件");
    }
    s.files.picks.delete(token);
    const batch = {};
    for (const { local, source } of items) {
      add(s, local, posix.join(folder, path.basename(local)), "upload", source, undefined, grant);
      s.files.jobs.at(-1).batch = batch;
    }
    void pump(s);
  });
  handle("download", async (s, { remotePath, paths = [remotePath], grant }, guard) => {
    if (
      !Array.isArray(paths) ||
      !paths.length ||
      paths.length > MAX_QUEUE ||
      paths.some((p) => !valid(p) || posix.normalize(p) !== p || p.endsWith("/"))
    )
      throw Error("请选择 1 至 100 个有效项目");
    const items = await channel(
      s,
      new AbortController().signal,
      async (call) => {
        const list = [];
        for (const remote of new Set(paths))
          list.push({ remote, source: entry(await call("lstat", remote)) });
        return list;
      },
      grant,
    );
    guard();
    const grouped = items.length > 1 || items[0].source.dir;
    if (windows && grouped) windows.checkDownloadNames(items.map(item => posix.basename(item.remote)));
    let target, before;
    if (grouped) {
      const result = await dialog.showOpenDialog(parent(s), {
        properties: ["openDirectory", "createDirectory"],
        message: "选择下载到的文件夹",
      });
      if (result.canceled || !result.filePaths.length) return;
      target = await fs.realpath(result.filePaths[0]);
      if (windows && !windows.absoluteWindowsPath(target)) throw Error("下载目录无效");
    } else {
      const name = posix.basename(items[0].remote);
      const result = await dialog.showSaveDialog(parent(s), {
        defaultPath: windows ? windows.suggestedDownloadName(name) : name,
      });
      if (result.canceled || !result.filePath) return;
      target = result.filePath;
      if (windows) {
        if (!windows.absoluteWindowsPath(target)) throw Error("下载路径无效");
        target = path.normalize(target);
      }
      before = await existing(() => fs.lstat(target));
    }
    guard();
    if (s.files.jobs.filter((j) => active(j.info)).length + items.length > MAX_QUEUE)
      throw Error("传输队列已满");
    const batch = {};
    for (const { remote, source } of items) {
      add(
        s,
        grouped ? path.join(target, posix.basename(remote)) : target,
        remote,
        "download",
        source,
        before && stamp(before),
        grant,
      );
      Object.assign(s.files.jobs.at(-1), { batch, grouped });
    }
    void pump(s);
  });
  for (const op of ["cancel", "retry", "resolve"])
    handle(op, (s, p) => {
      const j = s.files.jobs.find((j) => j.info.id === p.id);
      if (!j || j.info.status === "publishing") return;
      if (op !== "cancel" && j.grant !== p.grant) throw Error("权限已变化，请重新选择文件");
      if (op === "cancel") {
        if (j.abort) j.abort.abort();
        else if (active(j.info)) j.info.status = "cancelled";
      } else if (op === "retry" && j.info.status === "failed") {
        j.info.remotePath = j.original;
        j.local = j.initialLocal ?? j.local;
        if (windows && j.info.direction === "download") j.info.fileName = path.basename(j.local);
        j.choice = null;
        j.batch = {};
        j.info.status = "queued";
      } else if (op === "resolve" && j.info.status === "conflict") {
        choose(j, p.choice);
        if (p.all && j.batch) j.batch.policy = p.choice;
      }
      void pump(s);
    });
}
module.exports = { register, dispose, active, channel, valid };
