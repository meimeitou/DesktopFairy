import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { SelectProps } from "../Select";
import { DEFAULT_SETTINGS, finalizeSettings, getDefaultAssistantModel } from "../../shared/settings";
import DefaultModelsSettingsSection from "./DefaultModelsSettingsSection";

const selects = new Map<string, SelectProps>();
vi.mock("../Select", () => ({
  default: (props: SelectProps) => {
    selects.set(props["aria-labelledby"], props);
    return null;
  },
}));

beforeEach(() => selects.clear());

const provider = {
  ...DEFAULT_SETTINGS.providers[0],
  id: "provider-a",
  enabled: true,
  models: ["shared-name"],
  decisionModels: ["rule-model"],
};
const model = { providerId: provider.id, modelName: "shared-name" };

it("offers models by role and saves or clears an individual model reference", () => {
  const onChange = vi.fn();
  const settings = {
    ...DEFAULT_SETTINGS,
    providers: [provider, { ...provider, id: "provider-b" }, { ...provider, id: "disabled", enabled: false }],
    defaultModels: { translation: model },
  };
  renderToStaticMarkup(<DefaultModelsSettingsSection settings={settings} onChange={onChange} />);
  expect(selects.size).toBe(4);
  const decision = selects.get("default-model-decision");
  expect(decision.options.map(({ key }) => key)).toEqual(["", "provider-a::rule-model", "provider-b::rule-model"]);
  const fast = selects.get("default-model-fast");
  expect(fast.options.map(({ key }) => key)).toEqual(["", "provider-a::shared-name", "provider-b::shared-name"]);
  fast.onChange("provider-b::shared-name");
  expect(onChange).toHaveBeenLastCalledWith({ defaultModels: {
    translation: model,
    fast: { providerId: "provider-b", modelName: "shared-name" },
  } });
  selects.get("default-model-translation").onChange("");
  expect(onChange).toHaveBeenLastCalledWith({ defaultModels: {} });
});

it("preserves model settings and uses the assistant default only while the selection is available", () => {
  const settings = finalizeSettings({
    ...DEFAULT_SETTINGS,
    providers: [provider],
    defaultModels: { assistant: model },
  });
  expect(getDefaultAssistantModel(settings)).toEqual(model);
  expect(getDefaultAssistantModel({ ...settings, providers: [{ ...provider, enabled: false }] })).toBeUndefined();
  expect(getDefaultAssistantModel({ ...settings, providers: [{ ...provider, models: [] }] })).toBeUndefined();
});
