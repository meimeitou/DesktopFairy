const { integrationScript } = require('./terminalShellIntegration.cjs');

// Probe a separate, non-interactive channel, never the user's input stream.
// Match the account shell as well as the interpreter (sh may actually be bash).
const probe = 'printf "\\nDF_SHELL:%s:%s:%s\\n" "$SHELL" "$BASH_VERSION" "$ZSH_VERSION"';

// The deadline includes opening the SSH channel (PAM, jump hosts and cold logins).
// A fast reply still starts the interactive shell immediately.
function runProbe(conn, command, parse, timeout) {
  return new Promise((resolve) => {
    let finished = false;
    let stream;
    let reply = '';
    const finish = (shell, timedOut = false) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (!shell) stream?.close?.();
      resolve({shell, timedOut});
    };
    const timer = setTimeout(() => finish(undefined, true), timeout);
    try {
      conn.exec(command, (error, channel) => {
        if (error) return finish();
        channel.on('error', () => finish());
        if (finished) return channel.close();
        stream = channel;
        channel.stderr?.resume();
        channel.on('data', (chunk) => { reply = (reply + chunk.toString()).slice(-1024); });
        channel.on('close', (code) => {
          if (code !== 0) return finish();
          finish(parse(reply.trimEnd()));
        });
      });
    } catch { finish(); }
  });
}

function detectShell(conn, timeout = 10_000) {
  return runProbe(conn, probe, reply => {
    const match = /(?:^|\n)DF_SHELL:(?:[^:\r\n]*\/)?(bash|zsh):([^:\r\n]*):([^:\r\n]*)$/.exec(reply);
    if (match?.[1] === 'bash' && /^\d+\./.test(match[2]) && !match[3]) return 'bash';
    if (match?.[1] === 'zsh' && !match[2] && /^\d+\./.test(match[3])) return 'zsh';
  }, timeout);
}

// Check only the login shell's su/sudo chain. sudo may insert a monitor and
// allocate a different PTY. No process arguments or unrelated rows leave SSH.
async function detectChildShell(conn, pid) {
  if (!conn || !Number.isSafeInteger(pid) || pid < 2) return;
  const command = `LC_ALL=C ps -A -o pid= -o ppid= -o stat= -o comm= | awk -v root=${pid} '
    { parent[$1]=$2; state[$1]=$3; sub(/^.*\\//, "", $4); name[$1]=$4 }
    END {
      for (p in name) {
        if (name[p] !~ /^-?(bash|zsh)$/ || state[p] !~ /^S.*[+]/) continue
        a=parent[p]
        for (i=0; i<4 && name[a] ~ /^(sudo|su)$/; ++i) a=parent[a]
        if (i && a==root) { count++; shell=name[p] }
      }
      if (count==1) { sub(/^-/, "", shell); print "DF_CHILD_SHELL:" shell }
    }'`;
  const { shell } = await runProbe(conn, command, reply =>
    /(?:^|\n)DF_CHILD_SHELL:(bash|zsh)$/.exec(reply)?.[1], 3000);
  return shell;
}

function quote(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function startupCommand(shell, promptToken) {
  const parent = promptToken ? `printf '\\033]633;DFpid;${promptToken};%s\\007' "$$"` : ':';
  if (shell === 'bash') {
    // One-shot PROMPT_COMMAND lets the login shell run its own startup files.
    // Bash may have appended its own hooks after our first array entry.
    // Keep them, with DEBUG disarmed until the first real input (PS0).
    // The arithmetic expansion sets DF_BUSY and contributes zero characters.
    const first = [
      'if [[ $(declare -p PROMPT_COMMAND 2>/dev/null) == "declare -a"* ]]; then',
      "  unset 'PROMPT_COMMAND[0]'",
      'else unset PROMPT_COMMAND; fi',
      parent,
      integrationScript('bash', false, promptToken),
      'if [[ -n $DF_BASH_ACTIVE ]]; then',
      '  __df_after 0',
      '  if [[ $DF_BASH_ACTIVE == array ]]; then',
      `    PS0='\${DF_BUSY:0:$((DF_BUSY=0))}'"$PS0"`,
      '  else DF_BUSY=0; fi',
      'fi',
    ].join('\n');
    return `unset PROMPT_COMMAND; export PROMPT_COMMAND=${quote(first)}; exec -a -bash "$BASH" -i`;
  }
  if (shell !== 'zsh') throw new Error('不支持的 Shell');
  // Zsh has no --rcfile. Point a private temporary link at a pipe, remove
  // the link immediately and restore the original ZDOTDIR before user code.
  const init = [
    'if [[ $ZDOTDIR == /tmp/desktopfairy.???????? && -L "$ZDOTDIR/.zshenv" ]]; then',
    '  command unlink "$ZDOTDIR/.zshenv" && command rmdir "$ZDOTDIR"',
    'fi',
    'exec 9<&-',
    'if [[ $DF_HAS_ZDOT == 1 ]]; then export ZDOTDIR="$DF_OLD_ZDOT"; else unset ZDOTDIR; fi',
    'unset DF_HAS_ZDOT DF_OLD_ZDOT',
    'if [[ -r "${ZDOTDIR-$HOME}/.zshenv" ]]; then source "${ZDOTDIR-$HOME}/.zshenv"; fi',
    '__df_first_prompt() {',
    '  precmd_functions=("${(@)precmd_functions:#__df_first_prompt}")',
    '  unfunction __df_first_prompt',
    parent,
    integrationScript('zsh', false, promptToken),
    '  if (( $+functions[__df_after] )); then __df_after; fi',
    '}',
    'precmd_functions+=(__df_first_prompt)',
  ].join('\n');
  return [
    '[[ -d /dev/fd ]] || exec "$SHELL" -il',
    'td=$(command mktemp -d /tmp/desktopfairy.XXXXXXXX) || exec "$SHELL" -il',
    'command ln -s /dev/fd/9 "$td/.zshenv" || { command rmdir "$td"; exec "$SHELL" -il; }',
    'export DF_HAS_ZDOT=${+ZDOTDIR} DF_OLD_ZDOT="${ZDOTDIR-}"',
    'export ZDOTDIR="$td"',
    `exec "$SHELL" -il 9< <(printf '%s\\n' ${quote(init)})`,
  ].join('\n');
}

async function openInteractiveShell(conn, pty, callback, promptToken, cwd) {
  if (cwd && (typeof cwd !== 'string' || !cwd.startsWith('/') || /[\x00-\x1f]/.test(cwd))) return callback(new Error('无效的终端目录'));
  const {shell, timedOut} = await detectShell(conn);
  const prefix = cwd ? `cd ${quote(cwd)} || exit 1\n` : '';
  const plain = () => {
    if (cwd) return conn.exec(prefix + 'exec "$SHELL" -il', { pty }, (err, stream) => callback(err, stream, 'plain'));
    try { conn.shell(pty, (err, stream) => callback(err, stream, timedOut ? 'timeout' : 'plain')); }
    catch (error) { callback(error); }
  };
  if (!shell) return plain();
  try {
    conn.exec(prefix + startupCommand(shell, promptToken), { pty }, (error, stream) => {
      if (error) plain();
      else callback(null, stream, 'integrated');
    });
  } catch (error) { callback(error); }
}

module.exports = { detectShell, detectChildShell, startupCommand, openInteractiveShell };
