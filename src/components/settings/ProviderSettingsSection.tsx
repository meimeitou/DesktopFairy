import { Button, Input, Switch, warning } from "@cherrystudio/ui";
import { Aperture, Asterisk, Bot, Cloud, Eye, Plus, Search, Sparkle, Trash2, Waves } from "lucide-react";

import { useConfirm } from "../../hooks/useConfirm";
import { useEffect, useState } from "react";
import ManageModelsPanel from "../ManageModelsPanel";
import HintTip, { FieldHead } from "../HintTip";
import AddModelModal from "./AddModelModal";
import ProviderModelTest from "./ProviderModelTest";
import { decisionModelEndpoint } from "../../../electron/decisionModelRouting.mjs";
import AddProviderModal from "./AddProviderModal";
import {
  createCustomProvider,
  getEndpointPreview,
  getProviderTypeLabel,
  providerNeedsApiKey,
  type LlmProvider,
  type ProviderType,
} from "../../shared/providers";
import type { AppSettings } from "../../shared/settings";
import { updateProviderInSettings } from "../../shared/settings";
import {
  addModelToLists,
  enabledModelCount,
  enabledModelsWithKind,
  findEnabledModelKind,
  MODEL_KIND_LABELS,
  removeModelFromLists,
  type CuratedModelKind,
} from "../../shared/modelKind";
import "./ProviderSettingsSection.css";
import { resolveContextWindow } from "../../shared/contextUsage";

const api = window.electronAPI;
const CONTEXT_WINDOW_PRESETS = [
  { value: 128_000, label: "128k" },
  { value: 256_000, label: "256k" },
  { value: 512_000, label: "512k" },
  { value: 1_000_000, label: "1M" },
];

type CheckStatus = "idle" | "checking" | "success" | "failed";

interface Props {
  settings: AppSettings;
  onChange: (next: AppSettings) => void;
}

const providerIcons = [
  [/openai/i, Aperture, "#218576"],
  [/anthropic|claude/i, Asterisk, "#cf7955"],
  [/deepseek/i, Waves, "#547ae5"],
  [/gemini|google/i, Sparkle, "#7f67e2"],
  [/ollama/i, Bot, "#59627b"],
] as const;

function ProviderIcon({ name }: { name: string }) {
  const match = providerIcons.find(([pattern]) => pattern.test(name));
  const Icon = match?.[1] ?? Cloud;
  return <span className="provider-icon" style={{ background: match?.[2] ?? "var(--action)" }}>
    <Icon size={18} aria-hidden />
  </span>;
}

export default function ProviderSettingsSection({ settings, onChange }: Props) {
  const [selectedId, setSelectedId] = useState(
    () => settings.activeProviderId || settings.providers[0]?.id,
  );
  const [search, setSearch] = useState("");
  const [showAddProvider, setShowAddProvider] = useState(false);
  const [showAddModel, setShowAddModel] = useState(false);
  const [checkStatus, setCheckStatus] = useState<CheckStatus>("idle");
  const [checkMessage, setCheckMessage] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);
  const { confirm, dialog: confirmDialog } = useConfirm();

  const selected = settings.providers.find((entry) => entry.id === selectedId) ?? settings.providers[0];

  const patchProvider = (providerId: string, patch: Partial<LlmProvider>) => {
    onChange(updateProviderInSettings(settings, providerId, patch));
  };

  const selectProvider = (provider: LlmProvider) => {
    setSelectedId(provider.id);
    onChange({ ...settings, activeProviderId: provider.id });
  };

  const handleAddProvider = (name: string, type: ProviderType) => {
    setSearch("");
    setShowAddProvider(false);
    const provider = createCustomProvider(name, type);
    onChange({
      ...settings,
      providers: [...settings.providers, provider],
      activeProviderId: provider.id,
    });
    setSelectedId(provider.id);
  };

  const handleRemoveProvider = async (provider: LlmProvider) => {
    if (!(await confirm({ title: "删除服务商", content: `确定删除服务商「${provider.name}」吗？` }))) return;
    const nextProviders = settings.providers.filter(
      (p) => p.id !== provider.id,
    );
    const nextActive =
      settings.activeProviderId === provider.id
        ? nextProviders.find((p) => p.enabled)?.id ||
          nextProviders[0]?.id ||
          "openai"
        : settings.activeProviderId;
    const nextDeletedIds = provider.isSystem
      ? [
          ...new Set([
            ...(settings.deletedSystemProviderIds ?? []),
            provider.id,
          ]),
        ]
      : (settings.deletedSystemProviderIds ?? []);
    onChange({
      ...settings,
      providers: nextProviders,
      activeProviderId: nextActive,
      deletedSystemProviderIds: nextDeletedIds,
    });
    if (selectedId === provider.id) {
      setSelectedId(nextActive);
    }
  };

  const handleAddModel = (modelId: string, kind: CuratedModelKind) => {
    if (!selected) return;
    const id = modelId.trim();
    if (!id) return;
    const existingKind = findEnabledModelKind(selected, id);
    if (existingKind) {
      warning(`模型「${id}」已在${MODEL_KIND_LABELS[existingKind]}列表中`);
      return;
    }
    patchProvider(selected.id, addModelToLists(selected, id, kind));
    setShowAddModel(false);
  };

  const handleRemoveModel = (modelId: string) => {
    if (!selected) return;
    patchProvider(selected.id, removeModelFromLists(selected, modelId));
  };

  useEffect(() => {
    setCheckStatus("idle");
    setCheckMessage("");
    // 切换 provider 时重新掩码，避免密钥在无关条目上保持明文
    setShowApiKey(false);
  }, [selected?.id, selected?.apiHost, selected?.apiKey, selected?.type]);

  const handleCheckConnection = async () => {
    if (!selected) return;
    if (!selected.apiHost.trim()) {
      setCheckStatus("failed");
      setCheckMessage("请填写 API Host");
      return;
    }
    if (providerNeedsApiKey(selected) && !selected.apiKey.trim()) {
      setCheckStatus("failed");
      setCheckMessage("请填写 API Key");
      return;
    }

    setCheckStatus("checking");
    setCheckMessage("");
    try {
      const result = (await api.invoke("chat:check", {
        apiHost: selected.apiHost,
        apiKey: selected.apiKey,
        providerType: selected.type,
      })) as { ok: boolean; latencyMs: number; models: number };
      setCheckStatus("success");
      setCheckMessage(
        `连接成功 · ${result.models} 个可用模型 · ${result.latencyMs}ms`,
      );
    } catch (e) {
      setCheckStatus("failed");
      setCheckMessage(e instanceof Error ? e.message : "连接失败");
    }
  };

  const query = search.trim().toLowerCase();
  const rows = settings.providers.filter((provider) =>
    [provider.name, provider.type, provider.apiHost].some((value) => (value || "").toLowerCase().includes(query)));
  const endpointPreview = selected?.apiHost?.trim() ? getEndpointPreview(selected.apiHost, selected.type) : "";
  const decisionEndpoint = selected ? decisionModelEndpoint(selected) : "";

  return (
    <section className="settings-section provider-settings">
      <div className="provider-settings-layout">
        <aside className="provider-list-pane">
          <div className="provider-list-toolbar">
            <Search size={15} aria-hidden />
            <Input placeholder="搜索服务商" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="搜索模型服务" />
          </div>
          <div className="provider-list">
            {rows.length === 0 ? (
              <p className="provider-empty">暂无匹配的模型服务</p>
            ) : (
              rows.map((p) => (
                <div
                  key={p.id}
                  className={`provider-list-item${selected?.id === p.id ? " active" : ""}${!p.enabled ? " disabled" : ""}`}
                  onClick={() => selectProvider(p)}
                >
                  <ProviderIcon name={p.name} />
                  <div className="provider-item-info">
                    <span className="provider-list-name">{p.name}</span>
                    <span className="provider-list-meta">
                      {getProviderTypeLabel(p.type)}{!p.enabled ? " 停用" : ""}
                    </span>
                  </div>
                  {p.enabled && <i className="provider-online" />}
                </div>
              ))
            )}
            <Button variant="outline" className="provider-add-btn" onClick={() => setShowAddProvider(true)}>
              <Plus size={15} /> 添加服务商
            </Button>
          </div>
        </aside>

        <div className="provider-detail-pane">
          {selected ? <>
          <div className="provider-detail-header">
            <ProviderIcon name={selected.name} />
            <div className="provider-detail-id">
              <h4>{selected.name}</h4>
              <span className="provider-detail-type">
                {getProviderTypeLabel(selected.type)}
              </span>
            </div>
            <div className="provider-detail-actions">
              <div className="provider-enable">
                <span>启用</span>
                <HintTip tip="关闭后不会出现在模型选择器里。" />
                <Switch
                  checked={selected.enabled}
                  onCheckedChange={(checked) =>
                    patchProvider(selected.id, { enabled: checked })
                  }
                  aria-label="启用此服务商"
                />
              </div>
              <Button variant="ghost" size="icon" title={'删除 ' + selected.name} aria-label={'删除 ' + selected.name}
                onClick={() => void handleRemoveProvider(selected)}><Trash2 size={15}/></Button>
            </div>
          </div>

          {!selected.isSystem && <div className="field">
            <FieldHead htmlFor="provider-name" hint="显示在服务商列表和模型选择器里。">服务商名称</FieldHead>
            <Input id="provider-name" value={selected.name} onChange={(e) => patchProvider(selected.id, { name: e.target.value })} />
          </div>}
          <div className="field">
            <FieldHead
              htmlFor="provider-api-host"
              hint="填写服务根地址。实际请求会拼在 Host 后面。"
            >
              API Host
            </FieldHead>
            <Input id="provider-api-host" type="text" value={selected.apiHost} onChange={(e) =>
              patchProvider(selected.id, { apiHost: e.target.value })
            } placeholder={
              selected.type === "ollama"
                ? "http://localhost:11434"
                : selected.type === "anthropic"
                  ? "https://api.anthropic.com/v1"
                  : "https://api.openai.com/v1"
            } />
            {(endpointPreview || !!selected.decisionModels?.length) && (
              <details key={selected.id} className="provider-endpoint-details">
                <summary>接口地址</summary>
                {endpointPreview && (
                  <div className="provider-endpoint-entry">
                    <FieldHead>模型完整地址</FieldHead>
                    <p className="provider-endpoint">{endpointPreview}</p>
                  </div>
                )}
                {!!selected.decisionModels?.length && (
                  <div className="provider-endpoint-entry">
                    <FieldHead htmlFor="decision-endpoint" hint="默认按 API Host 拼接 SystemOne 地址。服务商提供独立部署地址时，可在这里填写完整 URL。">
                      决策接口地址
                    </FieldHead>
                    <Input id="decision-endpoint" value={selected.decisionEndpoint || ""}
                      placeholder={decisionModelEndpoint({ apiHost: selected.apiHost }) || "https://…/compatible-mode/v1/systemone"}
                      onChange={(event) => patchProvider(selected.id, { decisionEndpoint: event.target.value })} />
                  </div>
                )}
              </details>
            )}
          </div>

          {(providerNeedsApiKey(selected) || !!selected.decisionModels?.length) && (
            <div className="field">
              <FieldHead
                htmlFor="provider-api-key"
                hint="密钥只保存在本机。检测会探测模型列表接口，不消耗 tokens。"
              >
                API Key
              </FieldHead>
              <div className="provider-api-key-row">
                <Input id="provider-api-key" type={showApiKey ? "text" : "password"} value={selected.apiKey} onChange={(e) =>
                    patchProvider(selected.id, { apiKey: e.target.value })
                  } placeholder="sk-..." />
                <button
                  type="button"
                  className="provider-api-key-toggle"
                  onClick={() => setShowApiKey((v) => !v)}
                  aria-label={showApiKey ? "隐藏 API Key" : "显示 API Key"}
                  title={showApiKey ? "隐藏" : "显示"}
                >
                  <Eye size={14} />
                </button>
                <Button variant="outline" size="sm" className={`provider-check-btn${checkStatus === "success" ? " success" : ""}${checkStatus === "failed" ? " failed" : ""}`} onClick={() => void handleCheckConnection()} disabled={checkStatus === "checking"}>
                  {checkStatus === "checking" ? "检测中…" : "检测"}
                </Button>
              </div>
            </div>
          )}
          {!providerNeedsApiKey(selected) && !selected.decisionModels?.length && (
            <div className="field">
              <FieldHead hint="探测模型列表接口，确认 Host 与网络可达，不消耗 tokens。">
                连接
              </FieldHead>
              <div className="provider-check-row">
                <Button variant="outline" size="sm" className={`provider-check-btn${checkStatus === "success" ? " success" : ""}${checkStatus === "failed" ? " failed" : ""}`} onClick={() => void handleCheckConnection()} disabled={checkStatus === "checking"}>
                  {checkStatus === "checking" ? "检测中…" : "检测连接"}
                </Button>

              </div>
            </div>
          )}

          {checkMessage && (
            <p className={`provider-check-status ${checkStatus}`}>
              {checkMessage}
            </p>
          )}

          <div className="field">
            <FieldHead hint="拉取或手动添加要启用的对话 / Embedding / Rerank / 决策模型。">
              模型
            </FieldHead>
            <div className="provider-model-actions">
              <ManageModelsPanel
                provider={selected}
                onChange={(lists) =>
                  onChange(updateProviderInSettings(settings, selected.id, lists))
                }
              />
              <Button variant="outline" size="sm" onClick={() => setShowAddModel(true)}>
                手动添加
              </Button>
            </div>
          </div>
          {enabledModelCount(selected) > 0 && (
            <div className="field">
              <FieldHead hint="测试单个模型，或将其从所选模型中删除。">
                已选择
              </FieldHead>
              <table className="provider-model-table" aria-label="已选择的模型">
                <thead>
                  <tr>
                    <th scope="col">模型名称</th>
                    <th scope="col">类型</th>
                    <th scope="col">上下文窗口</th>
                    <th scope="col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {enabledModelsWithKind(selected).map((model) => {
                    const contextWindow = resolveContextWindow(model.id, selected.modelContextWindows?.[model.id]);
                    const isWindowPreset = CONTEXT_WINDOW_PRESETS.some(({ value }) => value === contextWindow);
                    return (
                      <tr key={`${selected.id}:${model.kind}:${model.id}`}>
                        <th scope="row">
                          <span className="provider-model-name">{model.id}</span>
                        </th>
                        <td>
                          <span className={`provider-model-kind kind-${model.kind}`}>
                            {MODEL_KIND_LABELS[model.kind]}
                          </span>
                        </td>
                        <td>
                          {model.kind === "chat" ? (
                            <select className="provider-model-context"
                              aria-label={`${model.id} 的上下文窗口`}
                              value={contextWindow}
                              onChange={(event) => patchProvider(selected.id, {
                                modelContextWindows: {
                                  ...selected.modelContextWindows,
                                  [model.id]: Number(event.currentTarget.value),
                                },
                              })}>
                              {!isWindowPreset && (
                                <option value={contextWindow}>{contextWindow.toLocaleString()} tokens</option>
                              )}
                              {CONTEXT_WINDOW_PRESETS.map(({ value, label }) => (
                                <option key={value} value={value}>{label}</option>
                              ))}
                            </select>
                          ) : <span className="provider-model-context-empty" aria-label="不适用">–</span>}
                        </td>
                        <td>
                          <div className="provider-model-row-actions">
                            <ProviderModelTest provider={selected} model={model.id} kind={model.kind}
                              decisionEndpoint={decisionEndpoint} />
                            <Button variant="ghost" size="sm" className="provider-model-delete"
                              aria-label={`删除 ${model.id}`} onClick={() => handleRemoveModel(model.id)}>
                              删除
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          </> : <p className="provider-empty">点击左侧「添加服务商」配置模型服务。</p>}
        </div>
      </div>

      {showAddProvider && (
        <AddProviderModal
          onClose={() => setShowAddProvider(false)}
          onConfirm={handleAddProvider}
        />
      )}
      {selected && showAddModel && (
        <AddModelModal
          providerName={selected.name}
          onClose={() => setShowAddModel(false)}
          onConfirm={handleAddModel}
        />
      )}
      {confirmDialog}
    </section>
  );
}
