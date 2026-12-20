export type ProviderType =
  | "openai"
  | "ollama"
  | "openai-response"
  | "anthropic";

export interface LlmProvider {
  id: string;
  name: string;
  type: ProviderType;
  apiHost: string;
  apiKey: string;
  enabled: boolean;
  isSystem: boolean;
  /** Curated chat / completion model ids shown in selectors */
  models: string[];
  /** Actual context capacity for a provider's custom model ids / gateway aliases. */
  modelContextWindows?: Record<string, number>;
  /** Enabled embedding models for future knowledge-base use */
  embeddingModels: string[];
  /** Enabled rerank models for future knowledge-base use */
  rerankModels: string[];
  decisionModels?: string[];
  decisionEndpoint?: string;
}

export const SYSTEM_PROVIDERS: LlmProvider[] = [
  {
    id: "openai",
    name: "OpenAI",
    type: "openai",
    apiHost: "https://api.openai.com/v1",
    apiKey: "",
    enabled: false,
    isSystem: true,
    models: ["gpt-4o-mini"],
    embeddingModels: [],
    rerankModels: [],
    decisionModels: [],
  },
  {
    id: "ollama",
    name: "Ollama",
    type: "ollama",
    apiHost: "http://localhost:11434",
    apiKey: "",
    enabled: false,
    isSystem: true,
    models: [],
    embeddingModels: [],
    rerankModels: [],
    decisionModels: [],
  },
];

export function createProviderId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `provider-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function defaultApiHostForType(type: ProviderType): string {
  if (type === "ollama") return "http://localhost:11434";
  if (type === "openai-response") return "https://api.openai.com/v1";
  if (type === "anthropic") return "https://api.anthropic.com/v1";
  return "";
}

export function createCustomProvider(
  name: string,
  type: ProviderType
): LlmProvider {
  return {
    id: createProviderId(),
    name: name.trim(),
    type,
    apiHost: defaultApiHostForType(type),
    apiKey: "",
    enabled: true,
    isSystem: false,
    models: [],
    embeddingModels: [],
    rerankModels: [],
    decisionModels: [],
  };
}

function normalizeIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function normalizeProvider(provider: LlmProvider): LlmProvider {
  return {
    ...provider,
    apiHost: typeof provider.apiHost === "string" ? provider.apiHost : "",
    apiKey: typeof provider.apiKey === "string" ? provider.apiKey : "",
    modelContextWindows: Object.fromEntries(Object.entries(provider.modelContextWindows || {}).filter(
      ([, value]) => Number.isSafeInteger(value) && value >= 4096 && value <= 10000000,
    )),
    models: normalizeIdList(provider.models),
    embeddingModels: normalizeIdList(provider.embeddingModels),
    rerankModels: normalizeIdList(provider.rerankModels),
    decisionModels: normalizeIdList(provider.decisionModels),
  };
}

export function withoutTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/** Normalize host for OpenAI-compatible /models and /chat/completions */
export function formatOpenAIHost(apiHost: string): string {
  const trimmed = withoutTrailingSlash(apiHost.trim());
  if (!trimmed) return "";
  if (trimmed.endsWith("/v1")) return trimmed;
  return `${trimmed}/v1`;
}

/** Ollama native base (no /v1 suffix) */
export function formatOllamaHost(apiHost: string): string {
  return withoutTrailingSlash(apiHost.trim())
    .replace(/\/v1$/, "")
    .replace(/\/api$/, "");
}

/** Anthropic SDK baseURL must include /v1 (SDK appends /messages only). */
export function formatAnthropicHost(apiHost: string): string {
  const trimmed = withoutTrailingSlash(apiHost.trim());
  if (!trimmed) return "";
  if (trimmed.endsWith("/v1")) return trimmed;
  return `${trimmed}/v1`;
}

/**
 * Preview / legacy Completions URL. Not used as the live chat request entry
 * (agent inference runs through Pi).
 */
export function getChatCompletionsUrl(
  apiHost: string,
  type: ProviderType
): string {
  return getEndpointPreview(apiHost, type);
}

export function getEndpointPreview(
  apiHost: string,
  type: ProviderType
): string {
  if (type === "ollama") {
    // Native Ollama chat (matches createOllama baseURL …/api)
    return `${formatOllamaHost(apiHost)}/api/chat`;
  }
  if (type === "openai-response") {
    return `${formatOpenAIHost(apiHost)}/responses`;
  }
  if (type === "anthropic") {
    return `${formatAnthropicHost(apiHost)}/messages`;
  }
  return `${formatOpenAIHost(apiHost)}/chat/completions`;
}

/** Catalog endpoint label for Manage Models UI (matches chat:list_models). */
export function getModelsListEndpointLabel(type: ProviderType): string {
  switch (type) {
    case "ollama":
      return "Ollama /api/tags";
    case "anthropic":
      return "Anthropic /v1/models";
    case "openai-response":
      return "OpenAI /v1/models（Responses）";
    default:
      return "OpenAI /v1/models";
  }
}

/** Ollama typically accepts empty keys. */
export function providerNeedsApiKey(
  typeOrProvider: ProviderType | Pick<LlmProvider, "type" | "id">
): boolean {
  if (typeof typeOrProvider === "string") {
    return typeOrProvider !== "ollama";
  }
  return typeOrProvider.type !== "ollama";
}
export function getProviderTypeLabel(type: ProviderType): string {
  switch (type) {
    case "ollama":
      return "Ollama";
    case "openai-response":
      return "OpenAI Responses";
    case "anthropic":
      return "Anthropic";
    default:
      return "OpenAI 兼容";
  }
}

export function cloneProviders(providers: LlmProvider[]): LlmProvider[] {
  return providers.map((p) => normalizeProvider(p));
}

export function mergeSystemProviders(
  providers: LlmProvider[],
  deletedIds?: string[]
): LlmProvider[] {
  const deleted = new Set(deletedIds ?? []);
  const byId = new Map(providers.map((p) => [p.id, p]));
  const merged: LlmProvider[] = [];
  for (const sys of SYSTEM_PROVIDERS) {
    if (deleted.has(sys.id)) continue;
    const existing = byId.get(sys.id);
    if (!existing) {
      merged.push(normalizeProvider(sys));
    } else {
      const existingModels = normalizeIdList(existing.models);
      merged.push(
        normalizeProvider({
          ...sys,
          ...existing,
          isSystem: true,
          models: existingModels.length > 0 ? existingModels : [...sys.models],
        })
      );
    }
  }
  for (const p of providers) {
    if (!p.isSystem && !merged.some((m) => m.id === p.id)) {
      merged.push(normalizeProvider(p));
    }
  }
  return merged;
}
