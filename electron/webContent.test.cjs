const { createServer } = require('node:http');
const { executeWebSearch, executeWebFetch, testWebSearchConfig } = require('./ai/piWebTools.cjs');

let server;
let address;

beforeAll(async () => {
  server = createServer((request, response) => {
    const query = new URL(request.url, 'http://fixture').searchParams.get('q');
    if (query === 'slow') return;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ results: [
      { title: 'Pi website', url: 'https://pi.dev/guide', content: 'Desktop documentation' },
    ] }));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  address = 'http://127.0.0.1:' + server.address().port;
});

afterAll(async () => {
  if (!server) return;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

it('uses the real Pi Search tool and returns its sources in the app format', async () => {
  const webSearchConfig = { provider: 'searxng', searxngUrl: address };
  const output = await executeWebSearch({ query: 'Desktop tools' }, { webSearchConfig });
  expect(output.results).toEqual([{ title: 'Pi website', url: 'https://pi.dev/guide', content: 'Desktop documentation' }]);
  expect(await testWebSearchConfig(webSearchConfig)).toMatchObject({ ok: true, count: 1 });
});

it('allows configured search endpoints without granting them to page fetching', async () => {
  const output = await executeWebFetch({ url: address });
  expect(output).toMatchObject({ ok: false, error: expect.stringMatching(/blocked/i) });
});

it('cancels the web worker while the provider request is pending', async () => {
  const controller = new AbortController();
  const received = new Promise((resolve) => server.once('request', resolve));
  const result = executeWebSearch({ query: 'slow' }, {
    signal: controller.signal,
    webSearchConfig: { provider: 'searxng', searxngUrl: address },
  });
  const checked = expect(result).rejects.toMatchObject({ name: 'AbortError' });
  await received;
  controller.abort();
  await checked;
});

it('reports a saved unsupported provider without making a network request', async () => {
  await expect(executeWebSearch({ query: 'test' }, { webSearchConfig: { provider: 'unsupported' } }))
    .rejects.toThrow('不支持当前搜索提供商');
});
