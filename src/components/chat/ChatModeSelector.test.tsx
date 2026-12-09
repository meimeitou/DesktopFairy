import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import ChatModeSelector from "./ChatModeSelector";

const store = vi.hoisted(() => ({ settings: {} as object }));
vi.mock("../../shared/settingsStore", () => ({ useSettings: () => store.settings }));
vi.mock("@cherrystudio/ui", () => {
  const Wrapper = ({ children }: { children: ReactNode }) => <>{children}</>;
  return {
    Button: ({ children, title }: { children: ReactNode; title: string }) => <button title={title}>{children}</button>,
    DropdownMenu: Wrapper,
    DropdownMenuTrigger: Wrapper,
    DropdownMenuContent: Wrapper,
    DropdownMenuRadioGroup: ({ children, value }: { children: ReactNode; value: string }) =>
      <div data-mode={value}>{children}</div>,
    DropdownMenuRadioItem: ({ children, value, disabled }: { children: ReactNode; value: string; disabled: boolean }) =>
      <button data-mode={value} disabled={disabled}>{children}</button>,
  };
});

it("disables smart mode and shows the setup hint when the decision model is unavailable", () => {
  store.settings = {};
  const html = renderToStaticMarkup(<ChatModeSelector mode="smart" onChange={vi.fn()} />);
  expect(html).toContain('title="当前模式：审批模式"');
  expect(html).toContain('<button data-mode="smart" disabled=""');
  expect(html).toContain("请在「设置 → 默认模型」配置可用的决策模型");
});

it("offers smart mode when the default decision model has a valid provider and endpoint", () => {
  store.settings = {
    defaultModels: { decision: { providerId: "provider", modelName: "decide" } },
    providers: [{ id: "provider", enabled: true, apiHost: "https://example.test/v1", apiKey: "fixture-key",
      decisionModels: ["decide"] }],
  };
  const html = renderToStaticMarkup(<ChatModeSelector mode="smart" onChange={vi.fn()} />);
  expect(html).toContain('title="当前模式：智能模式"');
  expect(html).toContain('<button data-mode="smart">');
});
