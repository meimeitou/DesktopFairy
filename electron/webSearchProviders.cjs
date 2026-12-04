const PROVIDER_IDS = ["duckduckgo", "tavily", "brave", "searxng"];

const DEFAULT_CONFIG = {
  provider: "duckduckgo",
  duckduckgoApiUrl: "https://api.duckduckgo.com",
  tavilyApiKey: "",
  tavilyApiUrl: "https://api.tavily.com",
  braveApiKey: "",
  braveApiUrl: "https://api.search.brave.com",
  searxngUrl: "https://searx.be",
};

const META = {
  duckduckgo: {
    label: "DuckDuckGo",
    description: "免费、无需 Key，适合快速查询。",
    requiresApiKey: false,
    defaultApiUrl: "https://api.duckduckgo.com",
  },
  tavily: {
    label: "Tavily",
    description: "专为 LLM 设计，支持搜索 + 内容抓取一体化。",
    requiresApiKey: true,
    apiKeyLabel: "Tavily API Key",
    defaultApiUrl: "https://api.tavily.com",
  },
  brave: {
    label: "Brave Search",
    description: "Brave Search API，免费额度 2000 次/月。",
    requiresApiKey: true,
    apiKeyLabel: "Brave Search API Key",
    defaultApiUrl: "https://api.search.brave.com",
  },
  searxng: {
    label: "SearXNG",
    description: "可自托管的元搜索引擎，提供实例 URL 即可。",
    requiresApiKey: false,
    defaultApiUrl: "https://searx.be",
  },
};

function isValidProvider(id) {
  return PROVIDER_IDS.indexOf(id) !== -1;
}

function normalizeWebSearchConfig(raw) {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_CONFIG };
  }
  const provider =
    typeof raw.provider === "string" && isValidProvider(raw.provider)
      ? raw.provider
      : DEFAULT_CONFIG.provider;
  const duckduckgoApiUrl =
    typeof raw.duckduckgoApiUrl === "string" && raw.duckduckgoApiUrl.trim()
      ? raw.duckduckgoApiUrl.trim()
      : DEFAULT_CONFIG.duckduckgoApiUrl;
  const tavilyApiKey =
    typeof raw.tavilyApiKey === "string" ? raw.tavilyApiKey : "";
  const tavilyApiUrl =
    typeof raw.tavilyApiUrl === "string" && raw.tavilyApiUrl.trim()
      ? raw.tavilyApiUrl.trim()
      : DEFAULT_CONFIG.tavilyApiUrl;
  const braveApiKey =
    typeof raw.braveApiKey === "string" ? raw.braveApiKey : "";
  const braveApiUrl =
    typeof raw.braveApiUrl === "string" && raw.braveApiUrl.trim()
      ? raw.braveApiUrl.trim()
      : DEFAULT_CONFIG.braveApiUrl;
  const searxngUrl =
    typeof raw.searxngUrl === "string" && raw.searxngUrl.trim()
      ? raw.searxngUrl.trim()
      : DEFAULT_CONFIG.searxngUrl;
  return {
    provider,
    duckduckgoApiUrl,
    tavilyApiKey,
    tavilyApiUrl,
    braveApiKey,
    braveApiUrl,
    searxngUrl,
  };
}

module.exports = {
  PROVIDER_IDS,
  DEFAULT_CONFIG,
  META,
  isValidProvider,
  normalizeWebSearchConfig,
};
