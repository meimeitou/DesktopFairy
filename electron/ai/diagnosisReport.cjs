const { randomUUID } = require('node:crypto');
const { redact } = require('../terminalCommandText.cjs');

function sanitize(text) {
  return redact(text).replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[地址]')
    .replace(/(?:\/Users|\/home)\/[^\s/]+/g,'~')
    .replace(/[\w.-]+@[\w.-]+/g,'[主机]')
    .replace(/!\[|<(?=[a-z!/])|\]\s*\(/gi, ' ');
}
function formatReport({ attempts, verifications, plan, subject }) {
  const lines = ['# 排障记录', '', '记录时间 ' + new Date().toLocaleString(), '', '## 故障现象', subject, '',
    '## 实际检查与处理'];
  if (!attempts.length) lines.push('暂无已执行记录');
  for (const a of attempts) {
    lines.push('- ' + new Date(a.startedAt).toLocaleString() + ' · ' + (a.source === 'agent' ? 'Pi' : '手动') +
      ' · ' + a.label + ' · 退出 ' + (a.exitCode ?? '未知') + ' · ' + a.durationMs + ' ms');
  }
  const skipped = plan.steps.filter(s => !s.commandId);
  const states = { skipped: '跳过', denied: '未获执行', interrupted: '中断', pending: '待处理' };
  if (skipped.length) lines.push('', '## 尚无执行证据', ...skipped.map(s => '- ' + s.title + ' · ' + (states[s.state] || '未知')));
  lines.push('', '## 验证记录');
  if (!verifications.length) lines.push('未验证');
  let previous;
  for (const [i, v] of verifications.entries()) {
    const passed = v.results.every(r => r.state === 'passed');
    const state = v.results.some(r => r.state === 'failed') ? '验证未通过' : !passed ? '验证未完成' :
      v.confirmed ? '用户确认已恢复' : '所选检查已通过';
    const conditions = JSON.stringify(v.checks);
    lines.push('', '### 第 ' + (i+1) + ' 轮 · ' + state + (previous && conditions !== previous ? ' · 条件已变化' : ''));
    previous = conditions;
    v.checks.forEach((c,j) => {
      const r = v.results[j];
      const expectation = c.kind === 'manual' ? '人工核对' : '期望退出 ' + c.code +
        (c.text ? ' · ' + ({ outputEquals: '等于', contains: '包含', notContains: '不包含', number: c.op }[c.kind]) + ' ' + c.text : '');
      lines.push('- ' + (r.timestamp ? new Date(r.timestamp).toLocaleString() : '未检查') +
        ' · ' + c.description + ' · ' + expectation + ' · ' + r.reason);
    });
  }
  const lastCheck = Math.max(0, ...(verifications.at(-1)?.results ?? []).map(r => r.timestamp || 0));
  if (lastCheck && attempts.some(a => a.startedAt > lastCheck)) lines.push('', '验证后又有操作，请重新验证当前状态。');
  lines.push('', '## 原因与后续建议', '待补充');
  return sanitize(lines.join('\n'));
}

function registerReports(ipc, service, boundSession) {
  const previews = new WeakMap();
  ipc.handle('terminal:diagnosis:report', async ({ sender }, input) => {
    const { action, topicId, baseId, path, reportId, sessionId, rootRequestId } = input;
    if (action === 'sanitize') return { content: sanitize(String(input.content).slice(0,65536)) };
    const topic = service?.getTopic(topicId);
    if (!topic || !topic.terminalTabId || topic.terminalTabId !== input.tabId) throw new Error('原对话已移除或变更');
    const kb = require('../knowledge/vaultService.cjs');
    const agent = require('../settingsSnapshot.cjs').getSnapshot()?.agents?.find(a => a.id === topic.agentId);
    const ids = kb.validIds(topic.knowledgeBaseIds ?? agent?.knowledgeBaseIds);
    const bases = kb.listBases().filter(b => ids.includes(b.id)).map(({id,name}) => ({id,name}));
    if (action === 'search') {
      const query = String(input.query || '').trim().slice(0,120) || '排障记录';
      if (!ids.length) return { hits: [], bases };
      const { hits } = await kb.query('search', { baseIds: ids, query, limit: 15 });
      return { hits: hits.filter(h => ids.includes(h.baseId)).slice(0,3).map(h =>
        ({ baseId: h.baseId, path: h.path, title: h.title, text: redact(h.text).slice(0,800) })), bases };
    }
    if (action === 'read') {
      if (!ids.includes(baseId)) throw new Error('知识库已解绑');
      const item = await kb.query('read', { baseId, path, endLine: 100 });
      return { content: redact(item.text).slice(0,3000) };
    }
    if (!previews.has(sender)) previews.set(sender, new Map());
    const items = previews.get(sender);
    const key = JSON.stringify([topicId, rootRequestId, sessionId]);
    if (action === 'preview') {
      let content, revision, item;
      if (input.historical) {
        content = sanitize(String(input.historical).slice(0,65536));
      } else {
        item = require('./diagnosisCase.cjs').activeCase(boundSession(sender, service, topicId, sessionId), input);
        const data = item.read({});
        revision = data.revision;
        content = formatReport({ ...data, subject: item.subject });
      }
      const id = randomUUID();
      if (items.size >= 10) items.delete(items.keys().next().value);
      items.set(key, { id, revision, expires: Date.now() + 1800000 });
      const now = new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString();
      const file = now.slice(0,16).replace(/[-:T]/g,'') + '-排障记录.md';
      return { reportId: id, bases, content, path: '排障记录/' + now.slice(0,7) + '/' + file };
    }
    const preview = items.get(key);
    if (action !== 'save' || !preview || !reportId || preview.id !== reportId || preview.expires <= Date.now()) throw new Error('报告已失效，请重新生成');
    if (!ids.includes(baseId)) throw new Error('请选择当前绑定的知识库');
    if (preview.revision != null) {
      const item = require('./diagnosisCase.cjs').activeCase(boundSession(sender, service, topicId, sessionId), input);
      if (preview.revision !== item.read({}).revision) throw new Error('排障记录有更新，请重新生成报告');
    }
    if (typeof input.content !== 'string' || !input.content.trim() || input.content.length > 65536) throw new Error('请检查报告正文');
    const content = sanitize(input.content);
    if (content !== input.content) return { sanitized: content };
    items.delete(key);
    try {
      return await kb.mutateNote('kb_create', { baseId, path, content });
    } catch (error) {
      if (!items.has(key)) items.set(key, preview);
      if (error.code === 'EEXIST') throw new Error('同名笔记已存在，请修改文件名');
      throw error;
    }
  });
}
module.exports = { registerReports, formatReport, sanitize };
