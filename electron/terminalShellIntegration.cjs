// In-memory hooks for a single interactive shell.
function integrationScript(shell, disable, promptToken) {
  if (!['bash', 'zsh'].includes(shell)) throw new Error('请选择 Bash 或 Zsh');
  const ready = (kind) => `printf '\\033]633;DF1;${kind}\\007'`;
  const emit = String.raw`local line="@{1:0:2048}"; line="@{line//[[:cntrl:]]/ }"; line="@{line//\\/\\\\}"; line="@{line//;/\\x3b}"; printf '\033]633;E;%s\007' "$line"; if [[ $1 == *[[:cntrl:]]* ]]; then printf '\033]633;DF1;partial\007'; fi; printf '\033]633;C\007'`.replaceAll('@{', '${');
  const end = String.raw`local rc=$?; printf '\033]633;D;${promptToken ? promptToken + ";" : ""}%s\007\033]7;file://%s%s\007' "$rc" "$HOSTNAME" "$PWD"; return "$rc"`;
  if (shell === 'zsh') {
    if (disable) return `if [[ -n $DF_ZSH_ACTIVE ]]; then autoload -Uz add-zsh-hook; add-zsh-hook -d preexec __df_before; add-zsh-hook -d precmd __df_after; unset DF_ZSH_ACTIVE; unfunction __df_before __df_after; ${ready('off')}; fi`;
    return `if [[ -n $ZSH_VERSION && -z $DF_ZSH_ACTIVE ]]; then autoload -Uz add-zsh-hook; __df_before() { ${emit}; }; __df_after() { ${end}; }; add-zsh-hook preexec __df_before; add-zsh-hook precmd __df_after; DF_ZSH_ACTIVE=1; ${ready('zsh')}; fi`;
  }
  if (disable) return [
    'if [[ -n $DF_BASH_ACTIVE ]]; then trap - DEBUG;',
    'if [[ $DF_BASH_ACTIVE == array ]]; then PROMPT_COMMAND=("${DF_SAVED_PROMPT[@]}");',
    'else PROMPT_COMMAND="$DF_SAVED_PROMPT"; fi;',
    'unset DF_SAVED_PROMPT DF_BASH_ACTIVE DF_BUSY; unset -f __df_before __df_after;',
    `${ready('off')}; fi`,
  ].join(' ');
  // Bash 5.1+ runs PROMPT_COMMAND arrays in order. Keep the user's entries
  // between our exit-status capture and rearming DEBUG for the next command.
  return [
    'if [[ -n $BASH_VERSION && -z $DF_BASH_ACTIVE ]]; then',
    'if [[ -n $(trap -p DEBUG) ]]; then echo "DesktopFairy: existing DEBUG trap, integration disabled"; else DF_BUSY=1;',
    `__df_before() { if [[ $DF_BUSY == 0 && $1 != __df_after* ]]; then DF_BUSY=1; ${emit}; fi; };`,
    `__df_after() { DF_BUSY=1; ${end.replace('local rc=$?', 'local rc=$1')}; };`,
    'if [[ $(declare -p PROMPT_COMMAND 2>/dev/null) == "declare -a"* ]]; then',
    'DF_SAVED_PROMPT=("${PROMPT_COMMAND[@]}");',
    `PROMPT_COMMAND=('__df_after $?' "\${DF_SAVED_PROMPT[@]}" 'DF_BUSY=0'); DF_BASH_ACTIVE=array;`,
    'else DF_SAVED_PROMPT="$PROMPT_COMMAND";',
    `PROMPT_COMMAND='__df_after $?; '"$DF_SAVED_PROMPT"$'\\nDF_BUSY=0'; DF_BASH_ACTIVE=1; fi;`,
    `trap '__df_before "$BASH_COMMAND"' DEBUG; ${ready('bash')}; fi; fi`,
  ].join(' ');
}
// Only run in the verified foreground shell. Never put either
// shell's prompt token in the command line, scrollback, or shell history.
function childScript(challenge, shell) {
  const version = shell === 'bash' ? 'BASH_VERSION' : 'ZSH_VERSION';
  const token = `'"$__df_child_key"'`;
  return [
    ` if [[ $- == *i* && -n $${version} && -z $DF_BASH_ACTIVE$DF_ZSH_ACTIVE ]]; then`,
    '__df_child_key=$(command od -An -N16 -tx1 /dev/urandom | command tr -d "[:space:]");',
    'if [ "${#__df_child_key}" = 32 ]; then',
    integrationScript(shell, false, token) + ';',
    'if [ -n "$DF_BASH_ACTIVE$DF_ZSH_ACTIVE" ]; then',
    `printf '\\033]633;DFchild;${challenge};%s\\007' "$__df_child_key";`,
    'fi; fi; fi',
  ].join(' ');
}
module.exports = { integrationScript, childScript };
