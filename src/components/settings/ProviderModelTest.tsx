import { Button } from "@cherrystudio/ui";
import { useState } from "react";
import type { CuratedModelKind } from "../../shared/modelKind";
import { providerNeedsApiKey, type LlmProvider } from "../../shared/providers";

const example = {
  state: { ticket_id: "T-1001", content: "订单支付后超过 24 小时仍未到账，用户无法继续使用核心服务，要求立即处理。" },
  questions: {
    department: {
      type: "choice", instructions: "应该由哪个团队处理？",
      criteria: { billing: "支付、退款和账单问题", technical: "产品故障和集成问题" },
    },
    escalate: { type: "noul", instructions: "是否需要立即通知值班人员？" },
    severity: {
      type: "score", instructions: "这个问题有多严重？",
      criteria: ["轻微问题，不影响功能", "部分功能受影响，但存在替代方案", "核心功能不可用，没有替代方案", "造成严重业务或安全影响"],
    },
  },
};

interface Props {
  provider: LlmProvider;
  model: string;
  kind: CuratedModelKind;
  decisionEndpoint: string;
}

export default function ProviderModelTest({ provider, model, kind, decisionEndpoint }: Props) {
  const providerType = provider.type;
  const apiHost = typeof provider.apiHost === "string" ? provider.apiHost : "";
  const apiKey = typeof provider.apiKey === "string" ? provider.apiKey : "";
  const endpoint = kind === "decision"
    ? (typeof decisionEndpoint === "string" ? decisionEndpoint : "")
    : apiHost;
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{ endpoint: string; apiKey: string; error?: string } | null>(null);
  const current = result?.endpoint === endpoint && result.apiKey === apiKey ? result : null;
  const supported = !(kind === "embedding" && providerType === "anthropic")
    && !(kind === "rerank" && (providerType === "anthropic" || providerType === "ollama"));
  const needsKey = kind === "decision" || providerNeedsApiKey(provider);
  const disabled = !supported || !endpoint.trim() || (needsKey && !apiKey.trim());

  async function test() {
    setResult(null);
    setLoading(true);
    try {
      if (kind === "decision") {
        await window.electronAPI.invoke("decision-model:test", { endpoint, model, apiKey }, example);
      } else {
        await window.electronAPI.invoke("model:test", { apiHost, apiKey, providerType, kind, model });
      }
      setResult({ endpoint, apiKey });
    } catch (cause) {
      setResult({ endpoint, apiKey, error: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="provider-model-test">
      <Button variant="outline" size="sm" disabled={loading || disabled} onClick={test}
        aria-label={`测试 ${model}`}
        title={!supported ? "此服务商协议没有对应的模型测试接口" : undefined}>
        {loading ? "测试中…" : "测试"}
      </Button>
      {current?.error && <span role="alert" className="provider-model-test-error">{current.error}</span>}
      {current && !current.error && <span role="status" className="provider-model-test-success">测试通过</span>}
    </div>
  );
}
