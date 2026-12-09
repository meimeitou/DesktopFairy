const { testProviderModel } = require('./modelTestService.cjs');

const config = { apiHost: 'https://example.test/gateway/v1', apiKey: 'fixture-key', model: 'chosen-model' };
it.each([
  ['openai', 'chat', 'chat/completions', { choices: [{}] }],
  ['openai-response', 'chat', 'responses', { output: [] }],
  ['anthropic', 'chat', 'messages', { content: [] }],
  ['openai', 'embedding', 'embeddings', { data: [{ embedding: [0.5] }] }],
  ['openai', 'rerank', 'rerank', { results: [{ index: 0 }] }],
])('tests the chosen %s %s model using its inference endpoint', async (providerType, kind, route, result) => {
  const request = vi.fn().mockResolvedValue(Response.json(result));
  await testProviderModel({ ...config, providerType, kind }, request);
  const [url, init] = request.mock.calls[0];
  expect(url).toBe(`${config.apiHost}/${route}`);
  expect(JSON.parse(init.body).model).toBe(config.model);
  expect(init.headers).toMatchObject(providerType === 'anthropic' ? { 'x-api-key': config.apiKey } : { Authorization: `Bearer ${config.apiKey}` });
});

it('uses the alternate reranks route when the singular route is missing', async () => {
  const request = vi.fn().mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ results: [{ index: 0 }] }));
  await testProviderModel({ ...config, providerType: 'openai', kind: 'rerank' }, request);
  expect(request.mock.calls.map(([url]) => url)).toEqual([`${config.apiHost}/rerank`, `${config.apiHost}/reranks`]);
});

it('reports an invalid inference response instead of treating HTTP 200 as a successful test', async () => {
  const request = vi.fn().mockResolvedValue(Response.json({ data: [] }));
  await expect(testProviderModel({ ...config, providerType: 'openai', kind: 'embedding' }, request))
    .rejects.toThrow('接口未返回该模型类型的有效结果');
});
