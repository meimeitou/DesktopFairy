const { randomUUID } = require('node:crypto');
const errors = [
  [/command not found|命令未找到|找不到命令/i, '命令未找到'],
  [/permission denied|权限不够|权限不足|拒绝访问/i, '权限不足'],
  [/address already in use|EADDRINUSE|port \d+ is already in use|地址已被使用/i, '端口占用'],
  [/no space left on device|设备上没有空间/i, '磁盘空间不足'],
  [/connection refused|拒绝连接/i, '连接被拒绝'],
  [/configuration file .*test failed|nginx: \[emerg\]/i, '配置检查异常'],
];
function serviceOf(cmd) {
  const match = cmd.match(/^(?:sudo +)?(?:systemctl +(?:status|restart|is-active|is-enabled|reload|start)|journalctl +-u) +([\w@][\w.@-]*)(?: +(?:--no-pager|-n +\d+))*$/);
  if (match) return match[1].replace(/\.service$/, '');
  if (/^(?:sudo +)?nginx +-t$/.test(cmd)) return 'nginx';
}
function createIncidents() {
  let recent = [], current, muted = false;
  const summary = () => ({ muted, ...(current && {
    id: current.id, anchorId: current.ids.at(-1), category: current.category,
    count: current.count, commandIds: current.ids,
  }) });
  function observe(row, checking = false) {
    const prior = current;
    current = null;
    recent = recent.filter(r => row.sequence - r.sequence < 20 && row.startedAt - r.time <= 300000);
    if (muted || checking || row.source !== 'user' || !row.trustedEnd || row.evidence !== 'shell' ||
        row.status !== 'exited' || row.interactive || row.exitCode == null || row.exitCode === 130) return;
    const cmd = row.command.trim();
    const complete = cmd && row.commandCompleteness === 'complete' && !row.truncated;
    const service = complete && serviceOf(cmd);
    const output = row.output.trim();
    const http = !row.exitCode && complete && !row.lossyOutput && /^curl\s/.test(cmd) &&
      !/[;&|<>\x60$()]/.test(cmd) && /(?:-w|--write-out)\s+['"]?%\{http_code\}['"]?(?:\s|$)/.test(cmd) && /^5\d\d$/.test(output);
    if (service && (row.exitCode || !/^(?:sudo +)?systemctl +(?:start|restart|reload) /.test(cmd))) {
      recent = recent.filter(r => r.cmd !== cmd);
      recent.push({ service, cmd, id: row.commandId, sequence: row.sequence, time: row.startedAt });
    }
    if ((!row.exitCode && !http) || (row.exitCode === 1 && !output && /^(?:grep|rg|test|diff|\[)\s/.test(cmd))) return;
    const category = http ? 'HTTP ' + output + ' · 可能异常' :
      (complete && errors.find(([pattern]) => pattern.test(output))?.[1]) || '命令失败';
    const same = complete && prior?.cmd === cmd && prior.cwd === row.cwd &&
      prior.category === category && row.startedAt - prior.time < 60000;
    const ids = service ? recent.filter(r => r.service === service).slice(-5).map(r => r.id) : [row.commandId];
    current = { id: randomUUID(), category, ids, cmd: complete ? cmd : undefined, cwd: row.cwd,
      time: row.startedAt, count: same ? prior.count + 1 : 1 };
  }
  function action({ id, action }) {
    if (action === 'mute' || action === 'unmute') {
      muted = action === 'mute';
      current = null;
      recent = [];
    } else if (action === 'dismiss' && id === current?.id) current = null;
    else throw new Error('提示已变化');
  }
  return { observe, summary, action };
}
module.exports = { createIncidents };
