const pty = process.platform === 'win32' ? null : require('node-pty');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { createUtf8BoundaryMiddleware, toBuffer } = require('./utf8Boundary.cjs');
const terminal = require('./terminalSessionState.cjs');

const sessions = new Map();

// VS Code shell integration protocol (OSC 633).
// These escape sequences are natively consumed by xterm.js and are invisible
// to the user. Shell integration hooks (preexec/precmd) emit them around
// every command, so no wrapper commands are needed.
//
//   OSC 633 ; C ST              → command start (preexec)
//   OSC 633 ; D ; <exit> ST     → command finished (precmd)
//
// ST = BEL (\x07).
// ─── Output pipeline middlewares ───
// Inspired by tabby's SessionMiddlewareStack but simplified to a synchronous
// unidirectional chain (PTY output → renderer). Each middleware is a factory
// returning (chunk: Buffer, session?) => Buffer. Stateful middlewares (UTF-8
// boundary) keep state in closure. OSC 633 capture state machine is NOT a
// middleware — it controls whether output flows to the renderer, so it stays
// in flushBatch.

// Strip residual OSC 633 markers so they never reach xterm (avoids visible
// noise in fallback scenarios where a manual printf emits duplicate end markers).
const OSC_633_STRIP_PATTERN = /\x1b\]633;[^\x07\x1b]*(?:\x07|\x1b\\)/g;
function createOsc633StripMiddleware() {
  return (chunk) => Buffer.from(chunk.toString('utf8').replace(OSC_633_STRIP_PATTERN, ''), 'utf8');
}

// OSC 7: file://<host><path> — macOS Terminal.app / iTerm2 standard for CWD.
const OSC7_CWD_PATTERN = /\x1b\]7;file:\/\/[^\/]*([^\x07\x1b]*)\x07/g;
function createOsc7CwdMiddleware() {
  return (chunk, session) => Buffer.from(chunk.toString('utf8').replace(OSC7_CWD_PATTERN, (_, p) => {
    try { session.cwd = decodeURIComponent(p); } catch { /* ignore malformed */ }
    return '';
  }), 'utf8');
}

// OSC 1337: CurrentDir=<path> — iTerm2 extension.
const OSC1337_CWD_PATTERN = /\x1b\]1337;CurrentDir=([^\x07\x1b]*)\x07/g;
function createOsc1337CwdMiddleware() {
  return (chunk, session) => Buffer.from(chunk.toString('utf8').replace(OSC1337_CWD_PATTERN, (_, p) => {
    session.cwd = p;
    return '';
  }), 'utf8');
}

function createSessionPipeline() {
  const utf8Boundary = createUtf8BoundaryMiddleware();
  const filters = [
    createOsc633StripMiddleware(),
    createOsc7CwdMiddleware(),
    createOsc1337CwdMiddleware(),
  ];
  return {
    // Apply UTF-8 boundary fixup first — returns complete characters only.
    fixUtf8(chunk) { return utf8Boundary(chunk); },
    // Then run OSC strip + CWD extraction filters.
    filter(chunk, session) {
      let data = chunk;
      for (const mw of filters) {
        data = mw(data, session);
        if (data.length === 0) return data;
      }
      return data;
    },
  };
}

// Foreground-process detection. The PTY spawns a shell (ptyProcess.pid); we use
// `ps -o tpgid=,pgid= -p <pid>` to read the controlling terminal's foreground
// process group (tpgid) vs the shell's own process group (pgid). When they
// match, the shell is at its prompt. When they differ, a child process is in
// the foreground — we then read that child's comm to classify it:
//   - ssh/mosh             → remote session (allow + annotate)
//   - known shells         → sub-shell / non-ssh remote shell (allow)
//   - anything else        → vim/less/python/... (block to avoid blind-typing)
// execFile (async) with array args avoids shell injection. On any ps failure we
// fall back to 'unknown' (treated as unsafe) so we never blind-type into vim/less.
const REMOTE_COMM_RE = /^(ssh|mosh|mosh-client)$/;
const SHELL_COMMS = new Set([
  'bash', 'zsh', 'sh', 'fish', 'dash', 'ksh', 'csh', 'tcsh', 'mksh',
  'ash', 'busybox', 'nu', 'nushell', 'elvish', 'xonsh', 'pwsh', 'powershell',
]);
// Programs that own the terminal but where injecting commands is intentional
// (user opted in). expect runs Tcl; allow by explicit user preference.
const ALLOWED_NON_SHELL_COMMS = new Set(['expect', 'expectk']);

function psFieldAsync(pid, field) {
  return new Promise((resolve) => {
    execFile('ps', ['-o', `${field}=`, '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }, (err, stdout) => {
      if (err) return resolve('');
      resolve(String(stdout || '').trim());
    });
  });
}

async function detectForeground(session) {
  const pid = session?.ptyProcess?.pid;
  if (!pid) return { kind: 'shell' };
  // Read tpgid and pgid as separate ps invocations — on macOS the combined
  // `tpgid=,pgid=` form leaks a "TPGID" header line into the output, while
  // single-field requests return a clean value.
  const tpgidRaw = await psFieldAsync(pid, 'tpgid');
  const pgidRaw = await psFieldAsync(pid, 'pgid');
  const tpgid = parseInt(tpgidRaw, 10);
  const pgid = parseInt(pgidRaw, 10);
  // NaN (ps failed) or tpgid 0 (no controlling tty, e.g. a non-interactive
  // shell). ps 失败时回退为 'unknown'（不安全），避免盲写到 vim/less。
  if (!Number.isFinite(tpgid) || !Number.isFinite(pgid)) return { kind: 'unknown' };
  if (tpgid === 0 || tpgid === pgid) return { kind: 'shell' };
  // A child process is foreground. The foreground-pg leader has pid === tpgid.
  const comm = await psFieldAsync(tpgid, 'comm');
  if (!comm) return { kind: 'blocked', comm: '' };
  const base = comm.split('/').pop();
  if (REMOTE_COMM_RE.test(base)) {
    const remoteHost = await parseRemoteHost(tpgid);
    return { kind: 'remote', comm: base, remoteHost };
  }
  if (SHELL_COMMS.has(base)) return { kind: 'shell', comm: base };
  if (ALLOWED_NON_SHELL_COMMS.has(base)) return { kind: 'shell', comm: base };
  return { kind: 'blocked', comm: base };
}

// Best-effort user@host extraction from the ssh/mosh argv tail.
async function parseRemoteHost(pid) {
  const args = await psFieldAsync(pid, 'args');
  if (!args) return '';
  const tokens = args.split(/\s+/).filter(Boolean);
  // Drop the program name and option flags; the last non-flag token is usually user@host.
  let host = '';
  for (let i = tokens.length - 1; i >= 1; i--) {
    const t = tokens[i];
    if (!t.startsWith('-')) { host = t; break; }
  }
  return host;
}

async function getTerminalForeground(sessionId) {
  const session = sessionId ? sessions.get(sessionId) : null;
  if (!session) return null;
  try {
    const fg = await detectForeground(session);
    return { ...fg, cwd: session.cwd || null };
  } catch {
    return { kind: 'unknown', cwd: session.cwd || null };
  }
}

async function isTerminalSessionBusy(sessionId) {
  const session = sessionId ? sessions.get(sessionId) : null;
  if (!session) return { busy: false };
  if (session.capture) return { busy: true, reason: 'agent' };
  if (session.commandRunning) return { busy: true, reason: 'command' };
  const fg = await detectForeground(session);
  if (fg.kind === 'blocked') return { busy: true, reason: 'foreground', comm: fg.comm || '' };
  if (fg.kind === 'unknown') return { busy: true, reason: 'unknown' };
  return { busy: false };
}

function shellQuote(str) {
  return "'" + String(str).replace(/'/g, "'\\''") + "'";
}

function isUtf8Locale(value) {
  return typeof value === 'string' && /utf-?8/i.test(value);
}

/** Electron GUI apps launched from Finder often have LANG=C / empty, which
 *  makes `ls`/git/python emit `?` or octal for CJK. Prefer the OS locale. */
function defaultUtf8Lang() {
  try {
    const loc = Intl.DateTimeFormat().resolvedOptions().locale || 'en-US';
    const [lang, region] = loc.replace(/-/g, '_').split('_');
    const langCode = lang || 'en';
    const regionCode = (region || langCode).toUpperCase();
    return `${langCode}_${regionCode}.UTF-8`;
  } catch {
    return 'en_US.UTF-8';
  }
}

function ensureUtf8Locale(env) {
  if (isUtf8Locale(env.LC_ALL) || isUtf8Locale(env.LC_CTYPE) || isUtf8Locale(env.LANG)) {
    return;
  }
  // LC_ALL=C would override LANG; drop a non-UTF-8 LC_ALL so LANG can take effect.
  if (env.LC_ALL && !isUtf8Locale(env.LC_ALL)) delete env.LC_ALL;
  env.LANG = defaultUtf8Lang();
}

function buildEnv() {
  const env = {};
  const keepKeys = [
    'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES',
    'TERM', 'TERM_PROGRAM',
    'TERM_PROGRAM_VERSION', 'COLORTERM', 'COLORFGBG', 'ITERM_SESSION_ID',
    'SSH_AUTH_SOCK', 'DISPLAY', 'EDITOR', 'VISUAL', 'PAGER', 'LESS',
    'LSCOLORS', 'CLICOLOR', 'NODE_REPL_HISTORY',
    // History — zsh/bash read these to locate the history file. Preserving
    // them helps when the parent process (e.g. a shell that launched
    // DesktopFairy from CLI) already has them set.
    'HISTFILE', 'HISTSIZE', 'SAVEHIST',
  ];
  for (const key of keepKeys) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  env.PATH = process.env.PATH || '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
  if (process.env.SHELL) env.SHELL = process.env.SHELL;
  if (process.env.XDG_CONFIG_HOME) env.XDG_CONFIG_HOME = process.env.XDG_CONFIG_HOME;
  if (process.env.HOMEBREW_PREFIX) env.HOMEBREW_PREFIX = process.env.HOMEBREW_PREFIX;
  ensureUtf8Locale(env);
  env.COLORTERM = env.COLORTERM || 'truecolor';
  return env;
}

// node-pty's darwin prebuild ships spawn-helper as 0644 in the npm tarball.
// posix_spawnp then fails with "posix_spawnp failed" because the helper is
// not executable. Fix it in-place before the first spawn (dev + packaged).
function ensureSpawnHelperExecutable() {
  let ptyRoot;
  try {
    ptyRoot = path.dirname(require.resolve('node-pty/package.json'));
  } catch {
    return;
  }
  const candidates = [
    path.join(ptyRoot, 'build', 'Release', 'spawn-helper'),
    path.join(ptyRoot, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'),
  ];
  for (const helper of candidates) {
    try {
      if (!fs.existsSync(helper)) continue;
      const st = fs.statSync(helper);
      if ((st.mode & 0o111) === 0) fs.chmodSync(helper, st.mode | 0o755);
    } catch { /* read-only / asar */ }
  }
}

function firstExistingDir(...dirs) {
  for (const dir of dirs) {
    if (!dir) continue;
    try {
      if (fs.statSync(dir).isDirectory()) return dir;
    } catch { /* try next */ }
  }
  return os.tmpdir();
}

function firstExistingFile(...files) {
  for (const file of files) {
    if (!file) continue;
    try {
      if (fs.existsSync(file)) return file;
    } catch { /* try next */ }
  }
  return '/bin/sh';
}

// Create a temporary shell integration script that sets up preexec/precmd
// hooks to emit OSC 633 sequences. This mirrors VS Code's approach:
// the shell itself emits the markers around every command, so the agent
// only needs to write `command\n` — no printf/stty/subshell wrapper.
function setupShellIntegration(shell, promptToken) {
  try {
    if (!shell || shell.includes('zsh')) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-zsh-'));
      const userZdotdir = process.env.ZDOTDIR || '';

      // .zshenv — zsh reads $ZDOTDIR/.zshenv FIRST, before any other rc file.
      // We set ZDOTDIR=tmpDir at spawn time so zsh finds this file. Here we
      // temporarily switch ZDOTDIR back to the user's, source their .zshenv
      // (which often sets HISTFILE/HISTSIZE/SAVEHIST and other env vars), then
      // restore ZDOTDIR to tmpDir so zsh still finds our .zshrc next.
      // Without this, the user's .zshenv is silently skipped and shell history
      // is lost (Up arrow shows nothing).
      const zshenv = [
        '# DesktopFairy shell integration (auto-generated .zshenv)',
        '__df_tmp_zdotdir="$ZDOTDIR"',
        userZdotdir ? `ZDOTDIR=${shellQuote(userZdotdir)}` : 'unset ZDOTDIR',
        'if [[ -f "$ZDOTDIR/.zshenv" ]]; then',
        '  source "$ZDOTDIR/.zshenv"',
        'elif [[ -z "$ZDOTDIR" && -f "$HOME/.zshenv" ]]; then',
        '  source "$HOME/.zshenv"',
        'fi',
        'ZDOTDIR="$__df_tmp_zdotdir"',
        'unset __df_tmp_zdotdir',
        '',
      ].join('\n');
      fs.writeFileSync(path.join(tmpDir, '.zshenv'), zshenv);

      // .zprofile — login shells (-l) read $ZDOTDIR/.zprofile after .zshenv
      // but before .zshrc. Same pattern: source user's .zprofile then restore.
      const zprofile = [
        '# DesktopFairy shell integration (auto-generated .zprofile)',
        '__df_tmp_zdotdir="$ZDOTDIR"',
        userZdotdir ? `ZDOTDIR=${shellQuote(userZdotdir)}` : 'unset ZDOTDIR',
        'if [[ -f "$ZDOTDIR/.zprofile" ]]; then',
        '  source "$ZDOTDIR/.zprofile"',
        'elif [[ -z "$ZDOTDIR" && -f "$HOME/.zprofile" ]]; then',
        '  source "$HOME/.zprofile"',
        'fi',
        'ZDOTDIR="$__df_tmp_zdotdir"',
        'unset __df_tmp_zdotdir',
        '',
      ].join('\n');
      fs.writeFileSync(path.join(tmpDir, '.zprofile'), zprofile);

      // .zshrc — restore ZDOTDIR, source user's .zshrc, then register hooks.
      const zshrc = [
        '# DesktopFairy shell integration (auto-generated)',
        userZdotdir ? `ZDOTDIR=${shellQuote(userZdotdir)}` : 'unset ZDOTDIR',
        '# /etc/zshrc runs BEFORE this file, while ZDOTDIR still pointed to our',
        '# temp dir. On macOS /etc/zshrc sets HISTFILE=${ZDOTDIR:-$HOME}/.zsh_history,',
        '# so HISTFILE now wrongly points into the temp dir. Re-evaluate with the',
        '# restored ZDOTDIR so zsh loads the user\'s real history file.',
        'if [[ -n "$HISTFILE" ]]; then',
        '  HISTFILE=${ZDOTDIR:-$HOME}/.zsh_history',
        'fi',
        'if [[ -f "$ZDOTDIR/.zshrc" ]]; then',
        '  source "$ZDOTDIR/.zshrc"',
        'elif [[ -z "$ZDOTDIR" && -f "$HOME/.zshrc" ]]; then',
        '  source "$HOME/.zshrc"',
        'fi',
        '',
        '# OSC 633 shell integration (VS Code compatible) + OSC 7 CWD report',
        "__df_preexec() { local command=\"${1:0:2048}\"; command=\"${command//[[:cntrl:]]/ }\"; printf '\\033]633;E;%s\\007' \"$command\"; if [[ $1 == *[[:cntrl:]]* ]]; then printf '\\033]633;DF1;partial\\007'; fi; printf '\\033]633;C\\007'; }",
        "__df_precmd() { printf '\\033]633;D;" + promptToken + ";%s\\007' \"$?\"; printf '\\033]7;file://%s%s\\007' \"$HOSTNAME\" \"$PWD\"; }",
        'preexec_functions+=(__df_preexec)',
        'precmd_functions+=(__df_precmd)',
        '',
      ].join('\n');
      fs.writeFileSync(path.join(tmpDir, '.zshrc'), zshrc);
      return { args: ['-l'], env: { ZDOTDIR: tmpDir }, cleanupDir: tmpDir, integrated: true };
    }
    if (shell.includes('bash')) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-bash-'));
      const bashrc = [
        '# DesktopFairy shell integration (auto-generated)',
        '[ -f ~/.bashrc ] && source ~/.bashrc',
        '[ -f ~/.bash_profile ] && source ~/.bash_profile',
        '',
        '# OSC 633 shell integration (VS Code compatible) + OSC 7 CWD report',
        '__df_in_cmd=1',
        "__df_preexec() { if [[ $__df_in_cmd -eq 0 && $1 != __df_precmd ]]; then __df_in_cmd=1; local command=\"${1:0:2048}\"; command=\"${command//[[:cntrl:]]/ }\"; printf '\\033]633;E;%s\\007' \"$command\"; if [[ $1 == *[[:cntrl:]]* ]]; then printf '\\033]633;DF1;partial\\007'; fi; printf '\\033]633;C\\007'; fi; }",
        "__df_precmd() { local status=$?; __df_in_cmd=1; printf '\\033]633;D;" + promptToken + ";%s\\007' \"$status\"; printf '\\033]7;file://%s%s\\007' \"$HOSTNAME\" \"$PWD\"; return \"$status\"; }",
        '__df_ready() { __df_in_cmd=0; }',
        'PROMPT_COMMAND="__df_precmd${PROMPT_COMMAND:+; $PROMPT_COMMAND}; __df_ready"',
        "trap '__df_preexec \"$BASH_COMMAND\"' DEBUG",
        '',
      ].join('\n');
      fs.writeFileSync(path.join(tmpDir, '.bashrc'), bashrc);
      return { args: ['--rcfile', path.join(tmpDir, '.bashrc')], env: {}, cleanupDir: tmpDir, integrated: true };
    }
  } catch { /* fall through to unsupported */ }
  return { args: ['-l'], env: {}, cleanupDir: null, integrated: false };
}

function cleanupSessionDir(session) {
  session.cancelPendingOutput();
  terminal.disposeSession(session, session.onDisconnected);
  if (session.integrationDir) {
    try { fs.rmSync(session.integrationDir, { recursive: true, force: true }); } catch { /* ignore */ }
    session.integrationDir = null;
  }
}

function stopActiveCapture(sessionId) {
  return terminal.interrupt(sessions.get(sessionId));
}

function registerPtyHandlers({ ipcMain, onDisconnected }) {
  if (!pty) return;
  ipcMain.handle('pty:create', async (event, { cols, rows, shell, cwd, initialCommand, tabId }) => {
    const sessionId = `pty_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const shellName = firstExistingFile(shell, process.env.SHELL, '/bin/zsh', '/bin/bash', '/bin/sh');
    const spawnCwd = firstExistingDir(cwd, process.env.HOME, os.homedir());

    const promptToken = require('node:crypto').randomUUID();
    const integration = setupShellIntegration(shellName, promptToken);
    const spawnOpts = {
      name: 'xterm-256color',
      cols: cols || 80,
      rows: rows || 24,
      cwd: spawnCwd,
      env: { ...buildEnv(), ...integration.env },
      // Raw bytes so UTF-8 boundary middleware can reassemble CJK/emoji
      // split across onData calls. Default 'utf8' would already insert U+FFFD.
      encoding: null,
    };
    ensureSpawnHelperExecutable();

    let ptyProcess;
    try {
      ptyProcess = pty.spawn(shellName, integration.args, spawnOpts);
    } catch {
      ensureSpawnHelperExecutable();
      try {
        ptyProcess = pty.spawn(shellName, integration.args, spawnOpts);
      } catch (err2) {
        const detail = err2 && err2.message ? err2.message : String(err2);
        throw new Error(`无法启动终端 (${shellName} @ ${spawnCwd}): ${detail}`);
      }
    }

    const sender = event.sender;
    const safeSend = (channel, data) => {
      try {
        if (!sender.isDestroyed()) sender.send(channel, data);
      } catch { /* receiver gone */ }
    };

    const session = {
      ptyProcess,
      onDisconnected,
      sender,
      sessionId,
      capture: null,
      commandRunning: false,
      promptToken,
      shellName,
      shellIntegrated: integration.integrated,
      integrationDir: integration.cleanupDir,
      cwd: null,
      pipeline: createSessionPipeline(),
      tabId,
    };
    terminal.reserveTab(sender, tabId, sessionId);
    terminal.attachHistory(session, shellName.includes('bash') ? 'bash-first-command' : 'shell', safeSend);

    const batchBuffer = [];
    let flushTimer = null;

    // Initial command injection — wait for the shell's first output (its
    // prompt) before writing. Writing before the shell reads its rc files
    // can race against prompt rendering and bracketed-paste negotiation.
    // A one-shot onData listener flushes the command once the shell is
    // producing output, which is a reliable signal that it's ready.
    const pendingInitial = typeof initialCommand === 'string' && initialCommand.length > 0
      ? initialCommand
      : null;
    let initialFlushed = false;
    const flushInitial = () => {
      if (initialFlushed || !pendingInitial) return;
      initialFlushed = true;
      if (initialFallbackTimer) {
        clearTimeout(initialFallbackTimer);
        initialFallbackTimer = null;
      }
      session.control.input(pendingInitial);
      try { ptyProcess.write(pendingInitial); } catch { /* shell died */ }
    };
    // Fallback: if the shell never produces output within 1.5s (rare, e.g.
    // a very slow .zshrc), flush anyway so the command isn't lost.
    let initialFallbackTimer = pendingInitial
      ? setTimeout(flushInitial, 1500)
      : null;

    const flushBatch = () => {
      if (!batchBuffer.length) return;

      // UTF-8 boundary fixup first — capture and display both need
      // complete characters, otherwise CJK/emoji would render as U+FFFD when
      // node-pty splits a multi-byte sequence across onData calls.
      const completeBuf = session.pipeline.fixUtf8(Buffer.concat(batchBuffer));
      batchBuffer.length = 0;
      if (completeBuf.length === 0) return;
      const batch = session.control.filterEcho(completeBuf.toString('utf8'));
      if (!batch) return;
      const frame = session.commandHistory.accept(batch, part =>
        session.pipeline.filter(Buffer.from(part), session).toString('utf8'));
      if (frame.data || frame.boundaries) safeSend('pty:output', { tabId, sessionId, ...frame });
    };

    session.cancelPendingOutput = () => {
      clearTimeout(initialFallbackTimer);
      clearTimeout(flushTimer);
      batchBuffer.length = 0;
    };
    ptyProcess.onData((data) => {
      if (session.disposed) return;
      // First output from the shell = it's ready. Flush the initial command
      // (if any) now so it runs against a live prompt.
      flushInitial();
      batchBuffer.push(toBuffer(data));
      if (!flushTimer) {
        flushTimer = setTimeout(() => {
          flushTimer = null;
          flushBatch();
        }, 16);
      }
    });

    ptyProcess.onExit(({ exitCode }) => {
      if (session.disposed) return;
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
        if (batchBuffer.length) flushBatch();
      }
      if (initialFallbackTimer) {
        clearTimeout(initialFallbackTimer);
      }

      cleanupSessionDir(session);
      safeSend('pty:exit', { tabId, sessionId, exitCode });
      sessions.delete(sessionId);
    });

    sessions.set(sessionId, session);
    return { sessionId };
  });

  ipcMain.handle('pty:input', async (_event, { sessionId, data }) => {
    const session = sessions.get(sessionId);
    if (session && session.sender === _event.sender) {
      session.control.input(data);
      session.ptyProcess.write(data);
    }
  });

  ipcMain.handle('pty:resize', async (_event, { sessionId, cols, rows }) => {
    const session = sessions.get(sessionId);
    if (session) session.ptyProcess.resize(cols, rows);
  });

  ipcMain.handle('pty:kill', async (_event, { sessionId }) => {
    const session = sessions.get(sessionId);
    if (session) {
      cleanupSessionDir(session);
      session.ptyProcess.kill();
      sessions.delete(sessionId);
    }
  });

  ipcMain.handle('pty:busy', async (_event, { sessionId }) => {
    try {
      return { ok: true, ...(await isTerminalSessionBusy(sessionId)) };
    } catch (err) {
      return { ok: false, busy: true, error: err.message || String(err) };
    }
  });


}

function runCommandInSession(sessionId, command, timeout, signal, _requireIdle, guard, toolCallId, control) {
  return terminal.runCommand(sessions.get(sessionId), command, timeout, signal, guard, toolCallId, control, detectForeground);
}

function killAllSessions() {
  for (const [id, session] of sessions) {
    cleanupSessionDir(session);
    try { session.ptyProcess.kill(); } catch { /* already dead */ }
    sessions.delete(id);
  }
}

function killSessionsForSender(sender) {
  for (const [id, session] of sessions) {
    if (session.sender === sender) {
      cleanupSessionDir(session);
      try { session.ptyProcess.kill(); } catch {}
      sessions.delete(id);
    }
  }
}

function getOwnedSession(sessionId, sender) {
  const session = sessions.get(sessionId);
  if (!session || session.sender !== sender || sender.isDestroyed?.()) throw new Error('终端会话不可用或不属于当前窗口');
  return session;
}

module.exports = {
  registerPtyHandlers,
  getOwnedSession,
  runCommandInSession,
  stopActiveCapture,
  killAllSessions,
  killSessionsForSender,
  getTerminalForeground,
  isTerminalSessionBusy,
};
