const { randomUUID } = require('node:crypto');
const { assertSingleLine, redact } = require('../terminalCommandText.cjs');

const operators = Object.freeze({
  lt: (a,b) => a < b, lte: (a,b) => a <= b, eq: (a,b) => a === b, gte: (a,b) => a >= b, gt: (a,b) => a > b,
});
function scalar(text) {
  return typeof text === 'string' && /^-?\d+(?:\.\d+)?$/.test(text) && text.replace(/\D/g, '').length <= 15;
}
function criterion(input) {
  const description = input?.description?.trim();
  if (!description || description.length > 200 || description !== redact(description)) throw new Error('请填写简短的验证目标，避免包含凭据');
  const { kind, code, text } = input;
  if (kind === 'manual') return { description, kind };
  if (!['exit', 'outputEquals', 'contains', 'notContains', 'number'].includes(kind) || !Number.isInteger(code) || code < 0 || code > 255) {
    throw new Error('请输入 0–255 的期望退出码');
  }
  const command = assertSingleLine(input.command).trim();
  if (kind !== 'exit' && (typeof text !== 'string' || !text.trim() || text.length > 512 || redact(text) !== text)) {
    throw new Error('请填写期望的完整输出，避免包含凭据');
  }
  if (kind === 'number' && (!scalar(text) || !Object.hasOwn(operators, input.op))) throw new Error('请填写不带单位、最多 15 位数字的阈值');
  return { description, command, kind, code, ...(kind !== 'exit' && { text }), ...(kind === 'number' && { op: input.op }) };
}

function judge(check, row) {
  const unclear = reason => ({ state: 'inconclusive', reason });
  if (row.status !== 'exited' || !row.trustedEnd || row.evidence !== 'shell' ||
      row.commandCompleteness !== 'complete' || row.exitCode == null || row.exitCode === 130 || row.interactive) {
    return unclear('命令、交互过程或退出状态无法确认');
  }
  if (row.command !== check.command) return unclear('命令与确认项不符');
  if (row.exitCode !== check.code) return { state: 'failed', reason: '实际退出 ' + row.exitCode };
  if (check.kind === 'exit') return { state: 'passed', reason: '退出 ' + row.exitCode };
  if (row.truncated || !row.output.trim() || redact(row.output) !== row.output || row.lossyOutput) {
    return unclear('输出为空、敏感、被截断或包含交互控制符');
  }
  const actual = row.output.replace(/\r\n/g, '\n').replace(/\n+$/, '');
  if (check.kind === 'number') {
    if (!scalar(actual)) return unclear('输出不是单个有效数值');
    return { state: operators[check.op](Number(actual), Number(check.text)) ? 'passed' : 'failed', reason: '实际数值 ' + actual };
  }
  if (check.kind === 'contains' || check.kind === 'notContains') {
    const found = actual.includes(check.text);
    return { state: found === (check.kind === 'contains') ? 'passed' : 'failed', reason: found ? '包含指定文本' : '未包含指定文本' };
  }
  const numeric = /^\d{1,6}$/.test(actual);
  return actual === check.text ? { state: 'passed', reason: numeric ? '实际输出 ' + actual : '输出与期望一致' }
    : { state: 'failed', reason: numeric ? '实际输出 ' + actual : '输出与期望不符' };
}

function createVerification(session, topicId, rootRequestId, inputs) {
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 5) throw new Error('每轮可设置 1–5 项检查');
  const checks = inputs.map(criterion);
  const commands = checks.map(c => c.command).filter(Boolean);
  if (new Set(commands).size !== commands.length) throw new Error('请合并重复的检查命令');
  const consumed = new Set();
  const id = randomUUID();
  const since = session.commandHistory.sequence;
  const candidates = [];
  const requests = new Map();
  const results = checks.map(() => ({ state: 'pending', reason: '等待检查' }));
  let confirmed = false;
  let revision = 0;
  const update = (index, result) => {
    results[index] = { ...result, timestamp: Date.now() };
    confirmed = false;
    revision++;
    session.liveCase?.record(snapshot());
  };
  function snapshot() {
    return { id, checks, results: [...results], candidates: [...candidates], confirmed, revision };
  }
  function observe(row) {
    if (row.sequence <= since) return;
    if (row.source === 'agent') {
      if (row.tool?.topicId !== topicId) return;
      const index = requests.get(row.tool.requestId)?.get(row.tool.toolCallId);
      if (index != null) update(index, { ...judge(checks[index], row), commandId: row.commandId });
      return;
    }
    checks.forEach((check, index) => {
      if (!check.command || check.command !== row.command) return;
      candidates.unshift({ index, commandId: row.commandId, startedAt: row.startedAt,
        exitCode: row.exitCode, ...judge(check, row) });
      candidates.length = Math.min(20, candidates.length);
      revision++;
    });
  }
  function evaluate({ index, commandId, manual, confirm, expectedRevision }) {
    if (expectedRevision !== revision) throw new Error('检查结果有更新，请重新核对');
    if (confirm) {
      if (!results.every(r => r.state === 'passed')) throw new Error('仍有检查未通过');
      confirmed = true;
      revision++;
      session.liveCase?.record(snapshot());
    } else {
      if (!Number.isInteger(index) || !checks[index]) throw new Error('检查项不存在');
      if (checks[index].kind === 'manual' && typeof manual === 'boolean') {
        update(index, { state: manual ? 'passed' : 'failed', reason: '用户人工核对' });
      } else {
        const candidate = candidates.find(c => c.index === index && c.commandId === commandId);
        if (!candidate) throw new Error('请选择本轮实际执行的命令');
        update(index, candidate);
      }
    }
    return snapshot();
  }
  function authorize(requestId, command, callId) {
    if (session.verification !== api || !callId || confirmed) throw new Error('本轮验证已结束');
    const calls = requests.get(requestId) ?? new Map();
    const index = checks.findIndex((c, i) => c.command === command && !consumed.has(i) && results[i].state === 'pending');
    if (index < 0 || calls.has(callId)) throw new Error('只允许执行本轮已确认且尚未执行的检查命令');
    consumed.add(index);
    calls.set(callId, index);
    requests.set(requestId, calls);
    update(index, { state: 'inconclusive', reason: '尚未取得完整结果' });
  }
  const api = { id, rootRequestId, topicId, checks, snapshot, observe, evaluate, authorize };
  return api;
}

function current(session, topicId, rootRequestId, id) {
  const item = session.verification;
  if (!id || item?.id !== id || item.topicId !== topicId || item.rootRequestId !== rootRequestId ||
    session.lastDiagnosis?.requestId !== rootRequestId) throw new Error('验证已失效，请重新开始');
  return item;
}

function verification(session, input) {
  const { topicId, rootRequestId, action, id } = input;
  if (session.lastDiagnosis?.topicId !== topicId || session.lastDiagnosis.requestId !== rootRequestId) {
    throw new Error('原排障已失效，请重新排障');
  }
  if (action === 'begin') {
    session.control.assertReady();
    if (session.capture) throw new Error('请等待当前检查结束');
    session.verification = createVerification(session, topicId, rootRequestId, input.checks);
    const value = session.verification.snapshot();
    session.liveCase?.record(value);
    return value;
  }
  if (action === 'active') {
    const item = session.verification;
    return item?.topicId === topicId && item.rootRequestId === rootRequestId ? item.snapshot() : null;
  }
  const item = current(session, topicId, rootRequestId, id);
  if (action === 'cancel') { delete session.verification; return; }
  if (action === 'evaluate') return item.evaluate(input);
  if (action === 'read') return item.snapshot();
  throw new Error('未知验证操作');
}

module.exports = { criterion, verification, current, judge, createVerification };
