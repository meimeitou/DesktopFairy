const { randomUUID } = require('node:crypto');
const { askUserInStream } = require('../agentToolApproval.cjs');

function bindPiExtensionUi(baseUi, deps, runSignal) {
  const automatic = () => deps.agentConfig?.chatMode === 'full-auto' || deps.getBypassApproval?.();
  async function ask(title, { options = [], placeholder } = {}, dialog = {}) {
    if (automatic()) return undefined;
    const question = title.trim() || 'Pi 扩展需要你的输入';
    const choiceValues = new Map(options.map((option) => [option.trim(), option]).filter(([label]) => label));
    const signals = [runSignal];
    if (dialog.signal) signals.push(dialog.signal);
    if (Number.isFinite(dialog.timeout) && dialog.timeout >= 0) signals.push(AbortSignal.timeout(dialog.timeout));
    const signal = AbortSignal.any(signals);
    if (signal.aborted || (options.length && !choiceValues.size)) return undefined;
    const result = await askUserInStream({
      requestId: deps.requestId,
      safeSend: deps.safeSend,
      onApprovalWaitStart: deps.onApprovalWaitStart,
      signal,
      toolCallId: `pi-dialog-${randomUUID()}`,
      questions: [{
        question,
        header: 'Pi 扩展',
        extensionDialog: true,
        placeholder,
        options: [...choiceValues.keys()].map((label) => ({ label })),
      }],
    });
    if (result.kind === 'aborted') return undefined;
    const answer = Object.hasOwn(result.answers, question) ? result.answers[question] : undefined;
    const value = choiceValues.size ? choiceValues.get(answer) : answer;
    result.close(value === undefined ? '已跳过' : '已回答', value !== undefined);
    return value;
  }

  return {
    ...baseUi,
    select: (title, options, dialog) => options.length ? ask(title, { options }, dialog) : Promise.resolve(undefined),
    async confirm(title, message, dialog) {
      if (automatic()) return !runSignal.aborted && !dialog?.signal?.aborted;
      const prompt = [title, message].filter(Boolean).join('\n');
      return await ask(prompt, { options: ['确认', '拒绝'] }, dialog) === '确认';
    },
    input: (title, placeholder, dialog) => ask(title, { placeholder }, dialog),
  };
}

module.exports = { bindPiExtensionUi };
