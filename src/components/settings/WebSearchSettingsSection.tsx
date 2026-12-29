import { Button, Input } from "@cherrystudio/ui";
import { Globe, Link, KeyRound, RotateCcw } from "lucide-react";
import Select from "../Select";
import SettingRow from "./SettingRow";
import { useMemo, useState } from "react";

import {
  WEB_SEARCH_PROVIDERS,
  getWebSearchProviderMeta,
  type WebSearchConfig,
  type WebSearchProviderId,
} from "../../shared/webSearch";
import type { AppSettings } from "../../shared/settings";

type TestResult =
  | { status: "idle" }
  | { status: "loading" }
  | {
      status: "success";
      provider: string;
      count: number;
      sample: { title: string; url: string } | null;
    }
  | { status: "error"; error: string };

interface WebSearchTestResponse {
  ok: boolean;
  provider?: string;
  count?: number;
  sample?: { title: string; url: string } | null;
  error?: string;
}

const api = window.electronAPI;

export default function WebSearchSettingsSection({
  settings,
  onChange,
}: Props) {
  const cfg = settings.webSearch;
  const meta = useMemo(
    () => getWebSearchProviderMeta(cfg.provider),
    [cfg.provider]
  );
  const [testResult, setTestResult] = useState<TestResult>({ status: "idle" });

  const updateCfg = (patch: Partial<WebSearchConfig>) => {
    onChange({ webSearch: { ...cfg, ...patch } });
  };

  const isTestable = meta.requiresApiKey
    ? !!(cfg[getApiKeyFieldName(cfg.provider)] || "").trim()
    : true;

  const handleTest = async () => {
    setTestResult({ status: "loading" });
    try {
      const result = (await api.invoke("websearch:test", cfg)) as WebSearchTestResponse;
      if (result?.ok) {
        setTestResult({
          status: "success",
          provider: result.provider,
          count: result.count || 0,
          sample: result.sample || null,
        });
      } else {
        setTestResult({
          status: "error",
          error: String(result?.error || "未知错误"),
        });
      }
    } catch (e) {
      setTestResult({
        status: "error",
        error: String(
          (e && typeof e === "object" && "message" in e
            ? (e as { message?: unknown }).message
            : e) || "调用失败",
        ),
      });
    }
  };

  const urlField = getApiUrlFieldName(cfg.provider);
  const url = cfg[urlField] ?? "";
  const customUrl = !!url.trim() && url.trim() !== meta.defaultApiUrl;

  return (
    <section>
      <div className="settings-rows">
        <SettingRow label="提供商" icon={Globe} labelId="search-provider" hint={meta.description}>
          <Select
            aria-labelledby="search-provider"
            value={cfg.provider}
            onChange={(value) => {
              updateCfg({ provider: value as WebSearchProviderId });
              setTestResult({ status: "idle" });
            }}
            options={WEB_SEARCH_PROVIDERS.map(({ id, label }) => ({ key: id, label }))}
          />
        </SettingRow>
        {meta.requiresApiKey && meta.apiKeyLabel && (
          <SettingRow icon={KeyRound} label={meta.apiKeyLabel} htmlFor="search-api-key" hint="密钥保存在本机。">
            <div className="field-with-action">
              <Input id="search-api-key" type="password" value={cfg[getApiKeyFieldName(cfg.provider)] || ""} onChange={(e) =>
                updateCfg({
                  [getApiKeyFieldName(cfg.provider)]: e.target.value,
                } as Partial<WebSearchConfig>)
              } placeholder={meta.apiKeyPlaceholder} autoComplete="off" />
              <Button variant="outline" size="sm" className={`settings-check-btn${testResult.status === "success" ? " success" : ""}${testResult.status === "error" ? " failed" : ""}`} onClick={() => void handleTest()} disabled={!isTestable || testResult.status === "loading"} title="检测 API Key 是否可用">
                {testResult.status === "loading" ? "检测中…" : "检测"}
              </Button>
            </div>
          </SettingRow>
        )}
        <SettingRow icon={Link} label={meta.apiUrlLabel} htmlFor="search-api-url"
          hint={customUrl ? "默认地址 " + meta.defaultApiUrl : cfg.provider === "duckduckgo" ? "此提供商使用固定端点。" : undefined}>
          <Input id="search-api-url" type="url" readOnly={cfg.provider === "duckduckgo"} value={url} placeholder={meta.apiUrlPlaceholder}
            onChange={(event) => updateCfg({ [urlField]: event.target.value })} />
        </SettingRow>
      </div>
      <Button variant="outline" className="settings-reset-url" disabled={!customUrl && url === meta.defaultApiUrl}
        title={meta.defaultApiUrl} onClick={() => updateCfg({ [urlField]: meta.defaultApiUrl })}>
        <RotateCcw size={14} />恢复默认端点
      </Button>
      {testResult.status === "success" && (
        <div
          className="field-hint"
          style={{ color: "var(--success)", marginTop: 6 }}
        >
          ✓ 检测通过，搜索到 {testResult.count} 条结果
          {testResult.sample && (
            <>
              <br />
              示例：
              <a
                href={testResult.sample.url}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: "inherit", textDecoration: "underline" }}
              >
                {testResult.sample.title.slice(0, 60)}
              </a>
            </>
          )}
        </div>
      )}
      {testResult.status === "error" && (
        <div
          className="field-hint"
          style={{ color: "var(--rust)", marginTop: 6 }}
        >
          ✗ 检测失败：{testResult.error}
        </div>
      )}
    </section>
  );
}

interface Props {
  settings: AppSettings;
  onChange: (patch: Partial<AppSettings>) => void;
}

function getApiKeyFieldName(id: WebSearchProviderId): keyof WebSearchConfig {
  switch (id) {
    case "tavily":
      return "tavilyApiKey";
    case "brave":
      return "braveApiKey";
    default:
      return "tavilyApiKey";
  }
}

function getApiUrlFieldName(id: WebSearchProviderId) {
  switch (id) {
    case "duckduckgo": return "duckduckgoApiUrl";
    case "searxng": return "searxngUrl";
    case "tavily": return "tavilyApiUrl";
    case "brave": return "braveApiUrl";
  }
}
