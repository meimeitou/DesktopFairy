const { randomUUID } = require('node:crypto');
const { assertSingleLine } = require('../terminalCommandText.cjs');

// This narrow set controls batch selection only. Every step still uses tool approval.
function batchCheck(command) {
  return /^(?:pwd|whoami|uptime|uname(?: -[asr])?|df(?: -[hk])?|nginx -t|systemctl (?:is-active|is-enabled) [\w@][\w.@-]*|systemctl status [\w@][\w.@-]* --no-pager|journalctl -u [\w@][\w.@-]* -n [1-9]\d? --no-pager)$/.test(command);
}
function stepOf(input) {
  const title = assertSingleLine(input.title).trim();
  const purpose = input.purpose ? assertSingleLine(input.purpose) : '';
  const command = input.command ? assertSingleLine(input.command).trim() : '';
  if (title.length > 120 || purpose.length > 300) throw new Error('请缩短步骤标题和说明');
  const batch = batchCheck(command) && input.kind !== 'change';
  return { id: randomUUID(), title, purpose, command, batch, selected: batch && input.selected !== false,
    kind: batch ? 'check' : 'change', state: 'pending' };
}
function batchRange(steps) {
  const ids = [];
  for (const step of steps) {
    if (step.state !== 'pending') continue;
    if (!step.batch) break;
    if (step.selected) ids.push(step.id);
  }
  return ids;
}
function createPlan(session, changed) {
  let id = randomUUID(), revision = 0, steps = [], active, continuous = false, epoch, mode;
  const snapshot = () => ({ id, revision, batchIds: batchRange(steps), steps: structuredClone(steps), continuous, busy: !!active,
    attempt: active && { planId: id, stepId: active.step.id, attemptId: active.id, revision } });
  function publish() { revision++; changed(); return snapshot(); }
  const inputEpoch = () => session.inputEpoch ?? 0;
  function stop(action) {
    continuous = false;
    if (active) {
      clearTimeout(active.timer);
      active.stopped = true;
      if (action === 'stop' || !active.written) {
        active.step.state = active.written ? 'unknown' : 'interrupted';
        const cancel = active.cancel;
        active = undefined;
        cancel?.();
      }
    }
    return publish();
  }
  function apply(input) {
    const { action, stepId } = input;
    if (action === 'read') {
      if (active && !active.requestId && active.expires < Date.now()) return stop('pause');
      return snapshot();
    }
    if (input.planId !== id) throw new Error('计划已替换');
    if (action === 'stop' || action === 'pause') {
      if (input.attemptId ? active?.id !== input.attemptId : input.revision !== revision)
        throw new Error('当前尝试已变化');
      return stop(action);
    }
    if (input.revision !== revision || active) throw new Error('步骤已更新，请核对最新计划');
    if (action === 'save') {
      if (!Array.isArray(input.steps) || !input.steps.length || input.steps.length > 8) throw new Error('仅支持 1–8 步');
      const next = input.steps.map(stepOf);
      const history = steps.filter(s => s.state !== 'pending');
      steps = [...history.slice(-50), ...next];
      id = randomUUID();
      continuous = false;
      return publish();
    }
    const step = steps.find(s => s.id === stepId);
    if (!step) throw new Error('未知步骤');
    if (action === 'select') {
      if (continuous || !step.batch || step.state !== 'pending' || typeof input.selected !== 'boolean')
        throw new Error('此步骤不可勾选');
      step.selected = input.selected;
      return publish();
    }
    if (action === 'skip') {
      if (step.state !== 'pending') throw new Error('此步骤已处理');
      continuous = false;
      step.state = 'skipped';
      return publish();
    }
    if (!['next', 'single', 'batch', 'retry'].includes(action) || !step.command ||
      (action === 'retry' ? !['unknown','interrupted','failed','denied','exited'].includes(step.state) : step.state !== 'pending')) {
      throw new Error('请选择可执行的步骤');
    }
    if (action === 'next' && (!continuous || epoch !== inputEpoch() || mode !== input.mode)) {
      continuous = false;
      publish();
      throw new Error('终端或模式已变化，连续执行已暂停');
    }
    session.control.assertReady();
    if (session.capture || input.mode === 'plan') throw new Error('当前终端不可执行');
    const batch = action === 'batch' || action === 'next';
    if (batch && batchRange(steps)[0] !== stepId) throw new Error('请先处理前面的独立步骤');
    if (!step.batch && input.confirmCommand !== step.command) throw new Error('请单独确认此命令');
    continuous = batch;
    mode = input.mode;
    epoch = inputEpoch();
    active = { id: randomUUID(), step, expires: Date.now() + 15000 };
    const pending = active;
    pending.timer = setTimeout(() => {
      if (active === pending && !pending.requestId) stop('pause');
    }, 15000);
    pending.timer.unref?.();
    step.state = 'waiting';
    delete step.commandId;
    delete step.exitCode;
    return publish();
  }
  function reserve(ref, requestId, actualMode, checkBinding, cancel) {
    const a = active;
    if (!a || ref.planId !== id || ref.revision !== revision || a.id !== ref.attemptId ||
        a.step.id !== ref.stepId || a.requestId || a.expires <= Date.now() || mode !== actualMode || actualMode === 'plan') {
      throw new Error('计划尝试已失效，请重新确认');
    }
    const step = a.step;
    function guard(command, callId) {
      if (a !== active || a.stopped || !callId || a.written || epoch !== inputEpoch() ||
          step.command !== command || !checkBinding()) {
        continuous = false;
        a.stopped = true;
        throw new Error('仅允许当前计划已确认的命令，终端或计划可能已变化');
      }
    }
    function finish(ok) {
      if (a !== active) return;
      active = undefined;
      if (!a.fact) step.state = a.written ? 'unknown' : a.callId ? 'denied' : 'interrupted';
      continuous = continuous && ok && !a.stopped && step.state === 'exited' && epoch === inputEpoch();
      continuous = continuous && batchRange(steps).length > 0;
      publish();
    }
    return {
      command: step.command,
      commit() {
        if (a !== active || a.requestId) throw new Error('计划尝试已失效，请重新确认');
        clearTimeout(a.timer);
        a.requestId = requestId;
        a.cancel = cancel;
      },
      preflight(command, callId) {
        guard(command, callId);
        if (a.callId) { a.stopped = true; continuous = false; throw new Error('本步骤只允许一次工具调用'); }
        a.callId = callId;
        step.state = 'approving';
        publish();
      },
      authorize(command, callId) {
        guard(command, callId);
        if (callId !== a.callId) throw new Error('计划调用不匹配');
        a.written = true;
        epoch++; // beginCapture increments exactly once, before writing to the PTY.
        step.state = 'running';
        publish();
      },
      finish,
    };
  }
  function observe(row) {
    const a = active;
    if (!a?.written || row.tool?.requestId !== a.requestId || row.tool.toolCallId !== a.callId) return;
    a.fact = true;
    // terminalControl.end advances the prompt epoch before this callback.
    if (row.trustedEnd) epoch++;
    const trusted = row.trustedEnd && row.evidence === 'shell' && row.status === 'exited' &&
      !row.interactive && row.commandCompleteness === 'complete' && row.command === a.step.command;
    Object.assign(a.step, { commandId: row.commandId, exitCode: row.exitCode,
      state: !trusted ? 'unknown' : row.exitCode === 0 ? 'exited' : 'failed' });
    publish();
  }
  return { apply, reserve, observe, snapshot, stop };
}
module.exports = { createPlan, stepOf, batchCheck };
