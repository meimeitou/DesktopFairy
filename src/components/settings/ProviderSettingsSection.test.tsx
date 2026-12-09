import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_SETTINGS } from "../../shared/settings";
import ProviderSettingsSection from "./ProviderSettingsSection";

vi.hoisted(() => {
  vi.stubGlobal("window", { electronAPI: { invoke: async () => [] } });
});

it("renders selected models as named rows with type, test and delete controls", () => {
  const provider = {
    ...DEFAULT_SETTINGS.providers[0],
    type: "openai" as const,
    enabled: true,
    apiHost: "https://example.test/v1",
    apiKey: "fixture-key",
    models: ["test-chat", "test-chat-legacy"],
    modelContextWindows: { "test-chat-legacy": 196_000 },
    embeddingModels: ["test-embedding"],
    rerankModels: ["test-rerank"],
    decisionModels: ["test-decision"],
  };
  const settings = {
    ...DEFAULT_SETTINGS,
    providers: [provider],
    activeProviderId: provider.id,
  };
  const html = renderToStaticMarkup(<ProviderSettingsSection settings={settings} onChange={vi.fn()} />);
  const details = html.match(/<details class="provider-endpoint-details">.*?<\/details>/)?.[0] ?? "";
  expect(details).toContain("<summary>接口地址</summary>");
  expect(details).toContain("https://example.test/v1/chat/completions");
  expect(details).toContain('id="decision-endpoint"');
  expect(details).toContain("https://example.test/v1/systemone");
  expect(html.indexOf('id="provider-api-host"')).toBeLessThan(html.indexOf(details));
  expect(html.indexOf(details)).toBeLessThan(html.indexOf('id="provider-api-key"'));
  const list = html.match(/<table.*?<\/table>/)?.[0] ?? "";
  expect(list).toContain('aria-label="已选择的模型"');
  expect(list.match(/scope="col"/g)).toHaveLength(4);
  expect(list.match(/scope="row"/g)).toHaveLength(5);
  for (const model of ["test-chat", "test-chat-legacy", "test-embedding", "test-rerank", "test-decision"]) {
    expect(list).toContain(`aria-label="测试 ${model}"`);
    expect(list).toContain(`aria-label="删除 ${model}"`);
  }
  expect(list).not.toContain("智能体默认");
  expect(list).toContain("上下文窗口");
  expect(list.match(/<select/g)).toHaveLength(2);
  expect(list).toContain('<option value="128000" selected="">128k</option>');
  expect(list).toContain('<option value="256000">256k</option>');
  expect(list).toContain('<option value="512000">512k</option>');
  expect(list).toContain('<option value="1000000">1M</option>');
  expect(list).toContain('<option value="196000" selected="">');
});
