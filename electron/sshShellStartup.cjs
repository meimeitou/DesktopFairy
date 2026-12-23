const { integrationScript } = require('./terminalShellIntegration.cjs');

// Probe a separate, non-interactive channel, never the user's input stream.
// Match the account shell as well as the interpreter (sh may actually be bash).
const probe = 'printf "\\nDF_SHELL:%s:%s:%s\\n" "$SHELL" "$BASH_VERSION" "$ZSH_VERSION"';

// The deadline includes opening the SSH channel (PAM, jump hosts and cold logins).
// A fast reply still starts the interactive shell immediately.
function detectShell(conn, timeout = 10_000) {
  return new Promise((resolve) => {
    let finished = false;
    let stream;
    let reply = '';
    const finish = (shell, timedOut = false) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (!shell) stream?.close();
      resolve({shell, timedOut});
    };
    const timer = setTimeout(() => finish(undefined, true), timeout);
    try {
      conn.exec(probe, (error, channel) => {
        if (error) return finish();
        channel.on('error', () => finish());
        if (finished) return channel.close();
        stream = channel;
        channel.stderr?.resume();
        channel.on('data', (chunk) => { reply = (reply + chunk.toString()).slice(-1024); });
        channel.on('close', (code) => {
          if (code !== 0) return finish();
          const match = /(?:^|\n)DF_SHELL:(?:[^:\r\n]*\/)?(bash|zsh):([^:\r\n]*):([^:\r\n]*)$/.exec(reply.trimEnd());
          if (match?.[1] === 'bash' && /^\d+\./.test(match[2]) && !match[3]) finish('bash');
          else if (match?.[1] === 'zsh' && !match[2] && /^\d+\./.test(match[3])) finish('zsh');
          else finish();
        });
      });
    } catch { finish(); }
  });
}

function quote(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function startupCommand(shell, promptToken) {
  if (shell === 'bash') {
    // One-shot PROMPT_COMMAND lets the login shell run its own startup files.
    // Leave a prompt installed by the user's profile alone.
    const first = [
      'unset PROMPT_COMMAND',
      integrationScript('bash', false, promptToken),
      'if [[ -n $DF_BASH_ACTIVE ]]; then __df_after 0; DF_BUSY=0; fi',
    ].join('\n');
    return `export PROMPT_COMMAND=${quote(first)}; exec -a -bash "$BASH" -i`;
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

async function openInteractiveShell(conn, pty, callback, promptToken) {
  const {shell, timedOut} = await detectShell(conn);
  const plain = () => {
    try { conn.shell(pty, (err, stream) => callback(err, stream, timedOut ? 'timeout' : 'plain')); }
    catch (error) { callback(error); }
  };
  if (!shell) return plain();
  try {
    conn.exec(startupCommand(shell, promptToken), { pty }, (error, stream) => {
      if (error) plain();
      else callback(null, stream, 'integrated');
    });
  } catch (error) { callback(error); }
}

module.exports = { detectShell, startupCommand, openInteractiveShell };
