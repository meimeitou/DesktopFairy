import { Upload } from "lucide-react";
import { Button, Input } from "@cherrystudio/ui";
import AgentAvatar from "../../AgentAvatar";

import { useMemo } from "react";
import { FieldHead } from "../../HintTip";
import Select from "../../Select";
import ModelSelector from "../../ModelSelector";
import type { AppSettings } from "../../../shared/settings";
import { getSelectableModelItems } from "../../../shared/settings";
import type { AgentConfig } from "../../../shared/agent";
import { AGENT_AVATARS, AGENT_ICONS, DEFAULT_AGENT_AVATAR } from "../../../shared/agentAvatar";

const api = window.electronAPI;

interface Props {
  settings: AppSettings;
  agent: AgentConfig;
  onChange: (patch: Partial<AgentConfig>) => void;
}

export default function AgentBasicSection({
  settings,
  agent,
  onChange,
}: Props) {
  const providerItems = useMemo(
    () => getSelectableModelItems(settings),
    [settings],
  );
  const providerOptions = settings.providers.filter((p) => p.enabled);

  const exactCompound =
    agent.providerId && agent.modelName
      ? `${agent.providerId}::${agent.modelName}`
      : "";
  const selectionValid =
    Boolean(exactCompound) &&
    providerItems.some((i) => i.value === exactCompound);
  const compound = selectionValid
    ? exactCompound
    : (providerItems[0]?.value ?? "");

  const selectedItem = providerItems.find((i) => i.value === compound);
  const selectedProvider =
    providerOptions.find((p) => p.id === selectedItem?.providerId) ||
    providerOptions.find((p) => p.id === agent.providerId) ||
    providerOptions[0];
  const modelsForProvider = selectedProvider?.models ?? [];

  const handleModelCompound = (value: string) => {
    const sep = value.indexOf("::");
    if (sep === -1) return;
    onChange({
      providerId: value.slice(0, sep),
      modelName: value.slice(sep + 2),
    });
  };

  const selectAvatarImage = async () => {
    // Uploading before the agent exists would store the file under the
    // shared "current" id, which a later upload would overwrite. Require a
    // materialized agent first (creating one is the first patch away).
    if (!agent.id) return;
    try {
      const packed = (await api.invoke(
        "agent:avatar:select",
        agent.id,
      )) as string | null;
      if (packed) onChange({ avatar: packed });
    } catch {
      /* ignore */
    }
  };

  const avatarButton = ({ id, name }: { id: string; name: string }) => (
      <button
        key={id}
        type="button"
        title={name}
        aria-label={name}
        aria-pressed={agent.avatar === id}
        onClick={() => onChange({ avatar: id })}
      >
        <AgentAvatar avatar={id} />
      </button>
  );

  return (
    <section className="settings-section agent-subsection">
      <div className="agent-identity">
        <div className="agent-identity-portrait">
          <AgentAvatar avatar={agent.avatar} seed={agent.id} tile className="agent-avatar-preview" />
          <Button variant="outline" size="sm" disabled={!agent.id} title={agent.id ? undefined : "智能体尚未就绪，暂时不能上传头像"} onClick={() => void selectAvatarImage()}>
            <Upload size={14} /> 上传图片
          </Button>
        </div>

        <div className="agent-identity-fields">
          <div className="field">
            <FieldHead htmlFor="agent-name">名称</FieldHead>
            <Input id="agent-name" type="text" value={agent.name} onChange={(e) => onChange({ name: e.target.value })} placeholder="个人助手" />
          </div>

          <div className="field">
            <FieldHead htmlFor="agent-desc">描述</FieldHead>
            <textarea
              id="agent-desc"
              rows={1}
              value={agent.description}
              onChange={(e) => onChange({ description: e.target.value })}
              placeholder="简短描述智能体的用途"
            />
          </div>
        </div>
      </div>

      <div className="field">
        <FieldHead>内置头像</FieldHead>
        <div className="agent-avatar-options" role="group" aria-label="内置头像">
          {[{ id: DEFAULT_AGENT_AVATAR, name: "小精灵" }, ...AGENT_ICONS].map(avatarButton)}
        </div>
        <details className="agent-legacy-avatars" open={AGENT_AVATARS.some(item => item.id === agent.avatar)}>
          <summary>更多头像</summary>
          <div className="agent-avatar-options">{AGENT_AVATARS.map(avatarButton)}</div>
        </details>
      </div>

      <div className="field agent-backend-field">
        <FieldHead hint="智能体对话与工具循环使用的模型。需先在「AI 模型」页配置 Provider。">
          后端模型
        </FieldHead>
        {providerItems.length === 0 ? (
          <p className="field-hint field-hint--after warn">
            请先在「AI 模型」中启用并配置 Provider。
          </p>
        ) : (
          <>
            <div className="agent-model-fields">
              <Select
                aria-label="服务商"
                options={providerOptions.filter(p => p.models.length).map(p => ({ key: p.id, label: p.name }))}
                value={selectedProvider?.id ?? ""}
                onChange={id => {
                  const first = providerItems.find(item => item.providerId === id);
                  if (first) handleModelCompound(first.value);
                }}
              />
              <ModelSelector
                models={modelsForProvider}
                value={selectedItem?.modelName ?? ""}
                onChange={modelName => onChange({ providerId: selectedProvider.id, modelName })}
                allowCustom={false}
              />
            </div>
            <p className="field-hint field-hint--after">用于当前智能体的对话和工具调用。</p>
            <p className="agent-model-help">服务商和可用模型可在「设置 → AI 模型」中管理。</p>
          </>
        )}
        {!selectionValid && providerItems.length > 0 ? (
          <p className="field-hint field-hint--after warn">
            当前后端模型已失效
            {agent.modelName ? `（${agent.modelName}）` : ""}
            ，请重新选择。
          </p>
        ) : selectedProvider && modelsForProvider.length === 0 ? (
          <p className="field-hint field-hint--after warn">
            该 Provider 尚未配置模型。
          </p>
        ) : null}
      </div>
    </section>
  );
}
