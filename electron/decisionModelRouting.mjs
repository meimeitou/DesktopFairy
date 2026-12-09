// Shared by the settings preview and manual test.
export function decisionModelEndpoint(provider) {
  if (provider.decisionEndpoint?.trim()) return provider.decisionEndpoint.trim();
  const base = (provider.apiHost || '').trim().replace(/\/+$/, '');
  if (!base || base.endsWith('/systemone')) return base;
  return base.endsWith('/v1') ? base + '/systemone' : base + '/v1/systemone';
}

/** Resolve only an explicitly configured, enabled decision model with usable credentials. */
export function getConfiguredDecisionModel(settings) {
  const model = settings?.defaultModels?.decision;
  if (!model?.providerId || typeof model.modelName !== 'string' || !model.modelName.trim()) return null;
  const provider = settings.providers?.find((entry) => entry.id === model.providerId &&
    entry.enabled && entry.decisionModels?.includes(model.modelName));
  if (typeof provider?.apiKey !== 'string' || !provider.apiKey.trim()) return null;
  const endpoint = decisionModelEndpoint(provider);
  if (!URL.canParse(endpoint) || !['http:', 'https:'].includes(new URL(endpoint).protocol)) return null;
  const key = provider.apiKey.trim();
  if (/^Bearer$/i.test(key)) return null;
  return { model: model.modelName, endpoint, apiKey: /^Bearer\s/i.test(key) ? key : `Bearer ${key}` };
}
