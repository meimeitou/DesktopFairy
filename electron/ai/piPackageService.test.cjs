const { registerPiPackageHandlers } = require('./piPackageService.cjs');

const sender = { mainFrame: {} };
const event = { sender, senderFrame: sender.mainFrame };
let search;
let request;

beforeEach(() => {
  const handlers = new Map();
  registerPiPackageHandlers({ handle: (key, fn) => handlers.set(key, fn) }, {
    getChatWindow: () => ({ webContents: sender }),
  });
  search = handlers.get('pi:extensions:search');
  request = vi.fn();
  vi.stubGlobal('fetch', request);
});

afterEach(() => vi.unstubAllGlobals());

it('searches the official catalog and returns package names and plain descriptions', async () => {
  request.mockResolvedValue(new Response(`
    <article data-package-name="@example/pi-tools">
      <p class="packages-desc">Review &amp; search tools</p>
    </article><article data-package-name="https://invalid.example"></article>
  `));
  await expect(search(event, '  review & search  ')).resolves.toEqual({
    source: 'catalog',
    packages: [{ name: '@example/pi-tools', description: 'Review & search tools' }],
  });
  const [url] = request.mock.lastCall;
  expect(url.origin + url.pathname).toBe('https://pi.dev/packages');
  expect(url.searchParams.get('type')).toBe('extension');
  expect(url.searchParams.get('name')).toBe('review & search');
});

it('uses npm Pi packages if the catalog refuses the request', async () => {
  request.mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ objects: [
      { package: { name: 'pi-tools', keywords: ['pi-package'] } },
      { package: { name: 'unrelated', keywords: ['tool'] } },
    ] }));
  await expect(search(event, 'tools')).resolves.toEqual({
    source: 'npm',
    packages: [{ name: 'pi-tools', description: '' }],
  });
  const [url] = request.mock.lastCall;
  expect(url.origin).toBe('https://registry.npmjs.org');
  expect(url.searchParams.get('text')).toBe('keywords:pi-package tools');
});

it('rejects invalid queries and frames before accessing the network', async () => {
  expect(() => search({ sender, senderFrame: {} }, 'tools')).toThrow('只有聊天窗口');
  await expect(search(event, '   ')).rejects.toThrow('搜索词');
  expect(request).not.toHaveBeenCalled();
});
