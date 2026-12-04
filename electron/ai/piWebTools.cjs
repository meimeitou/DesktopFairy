const { Worker } = require('node:worker_threads');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const os = require('node:os');
const { isIP } = require('node:net');
const path = require('node:path');
const { textPrefix } = require('./contextTokens.cjs');
const { findResultPassages } = require('./resultSearch.cjs');

function searchConfig(config = {}) {
  const provider = config.provider || 'duckduckgo';
  switch (provider) {
    case 'duckduckgo':
      if (config.duckduckgoApiUrl && config.duckduckgoApiUrl.replace(/\/$/, '') !== 'https://api.duckduckgo.com') {
        throw new Error('Pi Web Core 的 DuckDuckGo 使用固定端点，请恢复默认地址或选择其他搜索提供商');
      }
      return { provider };
    case 'brave':
      if (!config.braveApiKey?.trim()) throw new Error('请配置 Brave API Key');
      return {
        provider, braveApiKey: literalCredential(config.braveApiKey),
        braveBaseUrl: config.braveApiUrl?.replace(/\/(?:res\/v1\/?)?$/, '')?.concat('/res/v1'),
      };
    case 'tavily':
      if (!config.tavilyApiKey?.trim()) throw new Error('请配置 Tavily API Key');
      return { provider, tavilyApiKey: literalCredential(config.tavilyApiKey), tavilyBaseUrl: config.tavilyApiUrl };
    case 'searxng': {
      if (!config.searxngUrl?.trim()) throw new Error('请配置 SearXNG 实例 URL');
      const address = new URL(config.searxngUrl).hostname.replace(/^\[|\]$/g, '');
      const version = isIP(address);
      return {
        provider, searxngBaseUrl: config.searxngUrl,
        ...(version ? { ssrf: { allowRanges: [address + (version === 4 ? '/32' : '/128')] } } : {}),
      };
    }
    default:
      throw new Error('Pi Web Core 不支持当前搜索提供商，请在设置中选择 DuckDuckGo、Brave、Tavily 或 SearXNG');
  }
}

function literalCredential(value) {
  // Pi also supports command and environment credential sources. The
  // DesktopFairy API-key field supplies a literal string.
  return value.replace(/^[$!]/, (prefix) => prefix + prefix);
}

async function runWebTool(kind, args, config, signal) {
  signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(90000)]) : AbortSignal.timeout(90000);
  signal.throwIfAborted();
  const directory = await mkdtemp(path.join(os.tmpdir(), 'df-pi-web-'));
  let worker;
  let onAbort;
  try {
    await writeFile(path.join(directory, 'web-search.json'), JSON.stringify(config), { mode: 0o600 });
    signal.throwIfAborted();
    const env = { ...process.env, PI_CODING_AGENT_DIR: directory, TMPDIR: directory };
    for (const key of ['BRAVE_BASE_URL', 'TAVILY_BASE_URL', 'SEARXNG_BASE_URL']) delete env[key];
    worker = new Worker(path.join(__dirname, 'piWebWorker.cjs'), {
      env,
      workerData: { kind, args, directory },
    });
    return await new Promise((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      worker.once('message', ({ error, output }) => error ? reject(new Error(error)) : resolve(output));
      worker.once('error', reject);
      worker.once('exit', (code) => reject(new Error('Pi Web Core 提前退出，状态码 ' + code)));
    });
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
    await worker?.terminate();
    await rm(directory, { recursive: true, force: true });
  }
}

function sourceLinks(text) {
  const sources = new Map();
  for (const line of text.split('\n')) {
    // Pi Web Core 0.1 formats its provider citations as Markdown list items.
    const match = line.match(/^\d+\. \[(.+?)\]\((https?:\/\/\S+)\)(?: — (.*))?$/);
    if (!match) continue;
    const [, title, url, content = ''] = match;
    let parsed;
    try { parsed = new URL(url); } catch { continue; }
    if (parsed.username || parsed.password) continue;
    parsed.hash = '';
    if (!sources.has(parsed.href)) sources.set(parsed.href, { title, url, content });
  }
  return [...sources.values()].slice(0, 20);
}

async function executeWebSearch(args, deps = {}) {
  const query = String(args.query || '').trim();
  if (!query) throw new Error('query required');
  const domainFilter = [
    ...(args.allowed_domains || []),
    ...(args.blocked_domains || []).map((domain) => '-' + domain),
  ];
  const { text } = await runWebTool('search', { query, domainFilter, numResults: 8 }, searchConfig(deps.webSearchConfig), deps.signal);
  const results = sourceLinks(text);
  return {
    ok: true, query, results,
    ...(results.length ? {} : { content: textPrefix(text, 1000) }),
    ...(deps.resultStore ? { resultId: await deps.resultStore.put(text) } : {}),
  };
}

async function executeWebFetch(args, deps = {}) {
  const urls = [...new Set([args.url, ...(args.urls || [])].filter((url) => typeof url === 'string' && url.trim()).map((url) => url.trim()))];
  if (!urls.length || urls.length > 10) throw new Error('请提供 1 至 10 个 URL');
  const pages = await runWebTool('fetch', { urls }, { maxInlineContentChars: 12000, fetchRouting: { providers: ['http'] } }, deps.signal);
  const previewTokens = Math.min(1800, Math.floor(2800 / urls.length));
  const results = await Promise.all(pages.map(async ({ content, error, ...page }) => {
    const preview = textPrefix(content, previewTokens);
    const passages = !error && args.prompt ? await findResultPassages(content, args.prompt, previewTokens, deps.signal) : [];
    return {
      ...page,
      ...(error ? { error } : {}),
      ...(passages.length ? { passages } : { content: preview }),
      truncated: !error && (passages.length > 0 || preview !== content),
      totalChars: content.length,
      ...(!error && deps.resultStore ? { resultId: await deps.resultStore.put(content) } : {}),
    };
  }));
  return { ok: results.some((page) => !page.error), results, ...(results.every((page) => page.error) ? { error: results[0].error } : {}) };
}

async function testWebSearchConfig(config) {
  try {
    const { results } = await executeWebSearch({ query: 'Electron desktop application documentation' }, { webSearchConfig: config });
    const [sample] = results;
    return { ok: !!sample, count: results.length, ...(sample ? { sample } : { error: '搜索没有返回来源' }) };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

module.exports = { executeWebSearch, executeWebFetch, testWebSearchConfig };
