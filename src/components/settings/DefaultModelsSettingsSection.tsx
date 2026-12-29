import { Bot, Brain, Languages, Zap } from "lucide-react";
import Select from "../Select";
import SettingRow from "./SettingRow";
import {
  DEFAULT_MODEL_ROLES,
  getSelectableModelItems,
  type AppSettings,
  type DefaultModelRole,
} from "../../shared/settings";

const roles = {
  translation: { label: "翻译模型", icon: Languages, hint: "保存翻译任务的模型偏好。" },
  decision: { label: "决策模型", icon: Brain, hint: "用于智能模式判断本地文件修改是否需要审批。" },
  fast: { label: "快速模型", icon: Zap, hint: "保存快速任务的模型偏好。" },
  assistant: { label: "默认助手模型", icon: Bot, hint: "用于新建助手。未配置时沿用个人助手的模型。" },
} satisfies Record<DefaultModelRole, { label: string; icon: typeof Bot; hint: string }>;

interface Props {
  settings: AppSettings;
  onChange: (patch: Pick<AppSettings, "defaultModels">) => void;
}

export default function DefaultModelsSettingsSection({ settings, onChange }: Props) {
  const chatModels = getSelectableModelItems(settings);
  const decisionModels = getSelectableModelItems(settings, "decision");

  return (
    <section>
      <div className="settings-rows">
        {DEFAULT_MODEL_ROLES.map((role) => {
          const models = role === "decision" ? decisionModels : chatModels;
          const saved = settings.defaultModels?.[role];
          const selected = models.find((model) =>
            model.providerId === saved?.providerId && model.modelName === saved?.modelName,
          );
          const labelId = `default-model-${role}`;
          return (
            <SettingRow key={role} labelId={labelId} {...roles[role]}>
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
            </SettingRow>
          );
        })}
      </div>
      <p className="settings-note">
        {(!chatModels.length || !decisionModels.length) && "可在「AI 模型」中启用服务商并添加可选模型。"}
        翻译和快速模型选项会保存，供后续功能接入。
      </p>
    </section>
  );
}
