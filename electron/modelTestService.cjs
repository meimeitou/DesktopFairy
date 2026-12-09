const { formatAnthropicHost, formatOllamaHost, formatOpenAIHost } = require('./ai/providerModel.cjs');

const prompt = 'Reply with OK.';
const messages = [{ role: 'user', content: prompt }];

function modelProbe({ apiHost, providerType, kind, model }) {
  const base = formatOpenAIHost(providerType === 'ollama' ? formatOllamaHost(apiHost) : apiHost);
  if (kind === 'embedding' && providerType !== 'anthropic') {
    return { url: `${base}/embeddings`, body: { model, input: prompt }, valid: (data) => !!data?.data?.[0]?.embedding?.length };
  }
  if (kind === 'rerank' && providerType !== 'anthropic' && providerType !== 'ollama') {
    return {
      url: `${base}/rerank`, alternateUrl: `${base}/reranks`,
      body: { model, query: 'Which document mentions a cat?', documents: ['A cat is sleeping.', 'It is raining.'], top_n: 1 },
      valid: (data) => !!data?.results?.length,
    };
  }
  if (kind !== 'chat') throw new Error('此服务商协议没有对应的模型测试接口');
  if (providerType === 'anthropic') {
    return {
      url: `${formatAnthropicHost(apiHost)}/messages`, body: { model, messages, max_tokens: 16 },
      valid: (data) => Array.isArray(data?.content),
    };
  }
  if (providerType === 'openai-response') {
    return {
      url: `${base}/responses`, body: { model, input: prompt, max_output_tokens: 32 },
      valid: (data) => Array.isArray(data?.output),
    };
  }
  return {
    url: `${base}/chat/completions`, body: { model, messages, max_tokens: 32 },
    valid: (data) => !!data?.choices?.length,
  };
}

async function testProviderModel(config, request = fetch) {
  const { apiHost = '', apiKey = '', providerType, model } = config || {};
  if (!URL.canParse(apiHost) || !['http:', 'https:'].includes(new URL(apiHost).protocol)) {
    throw new Error('请输入有效的 HTTP 或 HTTPS API Host');
  }
  if (!model?.trim() || (providerType !== 'ollama' && !apiKey.trim())) {
    throw new Error('请填写模型名称和 API Key');
  }

  const { url, alternateUrl, body, valid } = modelProbe(config);
  const headers = { 'Content-Type': 'application/json' };
  if (providerType === 'anthropic') {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  const signal = AbortSignal.timeout(30000);
  const send = (endpoint, data) => request(endpoint, {
    method: 'POST', headers, body: JSON.stringify(data), redirect: 'error', signal,
  });

  let response = await send(url, body);
  if (alternateUrl && response.status === 404) {
    await response.body?.cancel();
    response = await send(alternateUrl, body);
  }
  if (url.endsWith('/chat/completions') && response.status === 400) {
    const error = await response.json().catch(() => null);
    if (error?.error?.param === 'max_tokens' || error?.error?.message?.includes?.('max_completion_tokens')) {
      const { max_tokens: budget, ...rest } = body;
      response = await send(url, { ...rest, max_completion_tokens: budget });
    }
  }
  if (!response.ok) throw new Error(`接口返回 HTTP ${response.status}`);
  const result = await response.json().catch(() => null);
  if (!valid(result)) throw new Error('接口未返回该模型类型的有效结果');
}

module.exports = { testProviderModel };
