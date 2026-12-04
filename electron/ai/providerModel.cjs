function withoutTrailingSlash(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function formatOpenAIHost(apiHost) {
  const trimmed = withoutTrailingSlash(apiHost);
  if (!trimmed) return '';
  if (trimmed.endsWith('/v1')) return trimmed;
  return `${trimmed}/v1`;
}

function formatOllamaHost(apiHost) {
  return withoutTrailingSlash(apiHost).replace(/\/v1$/, '').replace(/\/api$/, '');
}

/** Anthropic SDK baseURL must include /v1 (SDK appends /messages only). */
function formatAnthropicHost(apiHost) {
  const trimmed = withoutTrailingSlash(apiHost);
  if (!trimmed) return '';
  if (trimmed.endsWith('/v1')) return trimmed;
  return `${trimmed}/v1`;
}

module.exports = { formatOpenAIHost, formatOllamaHost, formatAnthropicHost };
