const { parentPort, workerData } = require('node:worker_threads');
const { readFile } = require('node:fs/promises');
const path = require('node:path');

async function loadTools() {
  const { DefaultResourceLoader, SettingsManager } = await import('@earendil-works/pi-coding-agent');
  const loader = new DefaultResourceLoader({
    cwd: workerData.directory,
    agentDir: workerData.directory,
    settingsManager: SettingsManager.inMemory(),
    noContextFiles: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    additionalExtensionPaths: [path.join(path.dirname(require.resolve('pi-web-core/package.json')), 'src/index.ts')],
  });
  await loader.reload();
  const { extensions, errors } = loader.getExtensions();
  if (errors.length) throw new Error(errors[0].error);
  return new Map(extensions.flatMap((extension) => [...extension.tools]));
}

function asText(result) {
  return result.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
}

async function execute() {
  const { kind, args } = workerData;
  const tools = await loadTools();
  // Tool implementations use sdk context only for provider-native model
  // routing, which is disabled in the DesktopFairy provider configuration.
  const tool = tools.get(kind === 'search' ? 'web_search' : 'web_fetch').definition;
  if (kind === 'search') {
    const result = await tool.execute('web-search', args);
    if (!result.details.successfulQueries) {
      throw new Error(result.details.error || result.details.results?.[0]?.error || '搜索失败');
    }
    return { text: asText(result) };
  }
  const results = [];
  for (const url of args.urls) {
    const result = await tool.execute('web-fetch', { url });
    const details = result.details || {};
    results.push({
      url, title: details.title || url, status: details.status, error: details.error,
      content: details.filePath ? await readFile(details.filePath, 'utf8') : asText(result),
    });
  }
  return results;
}

execute().then(
  (output) => parentPort.postMessage({ output }),
  (error) => parentPort.postMessage({ error: error.message }),
);
