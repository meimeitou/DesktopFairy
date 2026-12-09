import Select from "../Select";
import {
  DEFAULT_MODEL_ROLES,
  getSelectableModelItems,
  type AppSettings,
  type DefaultModelRole,
} from "../../shared/settings";

const LABELS: Record<DefaultModelRole, string> = {
  translation: "翻译模型",
  decision: "决策模型",
  fast: "快速模型",
  assistant: "默认助手模型",
};

interface Props {
  settings: AppSettings;
  onChange: (patch: Pick<AppSettings, "defaultModels">) => void;
}

export default function DefaultModelsSettingsSection({ settings, onChange }: Props) {
  const chatModels = getSelectableModelItems(settings);
  const decisionModels = getSelectableModelItems(settings, "decision");

  return (
    <section className="settings-section">
      {DEFAULT_MODEL_ROLES.map((role) => {
        const models = role === "decision" ? decisionModels : chatModels;
        const saved = settings.defaultModels?.[role];
        const selected = models.find((model) =>
          model.providerId === saved?.providerId && model.modelName === saved?.modelName,
        );
        const labelId = `default-model-${role}`;
        return (
          <div className="field" key={role}>
            <label id={labelId}>{LABELS[role]}</label>
            <Select
              aria-labelledby={labelId}
              value={selected?.value ?? (saved ? "unavailable" : "")}
              placeholder={saved ? `${saved.modelName}（不可用）` : "未配置"}
              options={[
                { key: "", label: "未配置" },
                ...models.map(({ value, label }) => ({ key: value, label })),
              ]}
              onChange={(value) => {
                const model = models.find((item) => item.value === value);
                const defaultModels = { ...settings.defaultModels };
                if (model) {
                  defaultModels[role] = { providerId: model.providerId, modelName: model.modelName };
                } else {
                  delete defaultModels[role];
                }
                onChange({ defaultModels });
              }}
            />
            {role === "decision" && <p className="field-hint">用于智能模式判断本地文件修改是否需要审批。</p>}
            {role === "assistant" && <p className="field-hint">用于新建助手。未配置时沿用个人助手的模型。</p>}
          </div>
        );
      })}
      {(!chatModels.length || !decisionModels.length) && (
        <p className="field-hint">可在「AI 模型」中启用服务商并添加可选模型。</p>
      )}
      <p className="field-hint">翻译和快速模型选项会保存，供后续功能接入。</p>
    </section>
  );
}
