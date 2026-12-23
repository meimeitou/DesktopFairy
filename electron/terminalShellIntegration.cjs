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
  if (disable) return `if [[ -n $DF_BASH_ACTIVE ]]; then trap - DEBUG; PROMPT_COMMAND="$DF_SAVED_PROMPT"; unset DF_SAVED_PROMPT DF_BASH_ACTIVE DF_BUSY; unset -f __df_before __df_after; ${ready('off')}; fi`;
  return `if [[ -n $BASH_VERSION && -z $DF_BASH_ACTIVE ]]; then if [[ -n $(trap -p DEBUG) || $(declare -p PROMPT_COMMAND 2>/dev/null) == "declare -a"* ]]; then echo "DesktopFairy: existing DEBUG trap or prompt array, integration disabled"; else DF_BUSY=1; DF_SAVED_PROMPT="$PROMPT_COMMAND"; __df_before() { if [[ $DF_BUSY == 0 && $1 != __df_after* ]]; then DF_BUSY=1; ${emit}; fi; }; __df_after() { DF_BUSY=1; ${end.replace('local rc=$?', 'local rc=$1')}; }; PROMPT_COMMAND='__df_after $?; '"$DF_SAVED_PROMPT"$'\\nDF_BUSY=0'; trap '__df_before "$BASH_COMMAND"' DEBUG; DF_BASH_ACTIVE=1; ${ready('bash')}; fi; fi`;
}
module.exports = { integrationScript };
