function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function callDecisionModel(config, sample, { signal, timeoutMs = 30000 } = {}) {
  const { endpoint, model, apiKey } = config || {};
  if (!endpoint?.trim() || !model?.trim() || !apiKey?.trim()) {
    throw new Error('请先在「设置 → AI 模型」填写接口地址、模型名称和 API Key');
  }
  if (!URL.canParse(endpoint) || !['https:', 'http:'].includes(new URL(endpoint).protocol)) {
    throw new Error('请输入完整的 HTTP 或 HTTPS 接口地址');
  }
  if (!isObject(sample?.state) || !isObject(sample.questions) || !Object.keys(sample.questions).length) {
    throw new Error('state 必须是 JSON 对象，questions 必须包含至少一个问题');
  }

  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetch(endpoint.trim(), {
    method: 'POST',
    headers: { Authorization: apiKey.trim(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: model.trim(), state: sample.state, questions: sample.questions }),
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new Error(`接口返回 HTTP ${response.status} ${response.statusText}`.trim());
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('接口响应不是有效的 JSON');
    throw error;
  }
}

function registerDecisionModelHandlers(ipcMain) {
  ipcMain.handle('decision-model:test', (_event, config, sample) => callDecisionModel(config, sample));
}

module.exports = { callDecisionModel, registerDecisionModelHandlers };
