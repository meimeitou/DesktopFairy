export type CuratedModelKind = "chat" | "embedding" | "rerank" | "decision";

export interface CatalogModel {
  id: string;
  kind: CuratedModelKind;
}

export const MODEL_KIND_LABELS: Record<CuratedModelKind, string> = {
  chat: "对话",
  embedding: "Embedding",
  rerank: "Rerank",
  decision: "决策模型",
};

export const MODEL_KIND_FILTERS: Array<{ id: "all" | CuratedModelKind; label: string }> = [
  { id: "all", label: "全部" },
  { id: "chat", label: "对话" },
  { id: "embedding", label: "Embedding" },
  { id: "rerank", label: "Rerank" },
  { id: "decision", label: "决策模型" },
];

export interface ProviderModelLists {
  models: string[];
  embeddingModels: string[];
  rerankModels: string[];
  decisionModels?: string[];
}

const listByKind = {
  chat: "models", embedding: "embeddingModels", rerank: "rerankModels", decision: "decisionModels",
} as const;

const kinds = Object.keys(listByKind) as CuratedModelKind[];

export function emptyProviderModelLists(): ProviderModelLists {
  return { models: [], embeddingModels: [], rerankModels: [], decisionModels: [] };
}

export function findEnabledModelKind(lists: ProviderModelLists, id: string): CuratedModelKind | undefined {
  return kinds.find((kind) => lists[listByKind[kind]]?.includes(id));
}

export function displayModelKind(
  id: string, original: ProviderModelLists, remoteKind: Map<string, CuratedModelKind>
): CuratedModelKind {
  return findEnabledModelKind(original, id) ?? remoteKind.get(id) ?? "chat";
}

export function partitionDraftToArrays(
  draftIds: Iterable<string>, original: ProviderModelLists, remoteKind: Map<string, CuratedModelKind>
): ProviderModelLists {
  const lists = emptyProviderModelLists();
  for (const id of [...new Set(draftIds)].sort((a, b) => a.localeCompare(b))) {
    const kind = displayModelKind(id, original, remoteKind);
    lists[listByKind[kind]].push(id);
  }
  return lists;
}

export function enabledModelsWithKind(lists: ProviderModelLists): CatalogModel[] {
  return kinds.flatMap((kind) => (lists[listByKind[kind]] ?? []).map((id) => ({ id, kind })));
}

export function enabledModelCount(lists: ProviderModelLists): number {
  return kinds.reduce((count, kind) => count + (lists[listByKind[kind]]?.length ?? 0), 0);
}

export function providerHasModelId(lists: ProviderModelLists, id: string): boolean {
  return findEnabledModelKind(lists, id) !== undefined;
}

export function addModelToLists(lists: ProviderModelLists, id: string, kind: CuratedModelKind): ProviderModelLists {
  if (providerHasModelId(lists, id)) return lists;
  const key = listByKind[kind];
  return { ...lists, [key]: [...(lists[key] ?? []), id].sort((a, b) => a.localeCompare(b)) };
}

export function removeModelFromLists(lists: ProviderModelLists, id: string): ProviderModelLists {
  const result = emptyProviderModelLists();
  for (const kind of kinds) {
    const key = listByKind[kind];
    result[key] = (lists[key] ?? []).filter((entry) => entry !== id);
  }
  return result;
}
