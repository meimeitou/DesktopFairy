// vi.hoisted runs before ES module imports; AgentMcpEditor/AgentToolsSection
// read `window.electronAPI` at module top level, and node env has no window.
vi.hoisted(() => {
  const stub = {
    invoke: async () => [],
    onMcpStatusChanged: () => () => {},
  };
  // Unchecked cast: minimal window shape for node-env SSR test.
  globalThis.window = { electronAPI: stub } as unknown as typeof window;
});

import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import AgentToolsSection from "./AgentToolsSection";
import {
  createPersonalAssistantDefaults,
  type AgentConfig,
} from "../../../shared/agent";

const baseAgent: AgentConfig = createPersonalAssistantDefaults({
  id: "test-agent",
  builtinRole: undefined,
});

/** Tool rows render as `<li><div class="agent-toggle-main">…<strong>{name}</strong>…`.
 * Tool name === tool id, but the HintTip text mentions ids too, so anchor on
 * the <strong> title row instead of a bare indexOf. */
function renderRow(agent: AgentConfig, context: "local" | "terminal" | "terminal-remote", toolId: string): string {
  const html = renderToStaticMarkup(
    <AgentToolsSection
      panel="builtin"
      agent={agent}
      onAgentChange={() => {}}
      context={context}
    />
  );
  const anchor = `<strong>${toolId}</strong>`;
  const rowStart = html.indexOf(anchor);
  expect(rowStart, `tool row for ${toolId} should render`).toBeGreaterThan(-1);
  return html.slice(rowStart, html.indexOf("</li>", rowStart));
}

function switchStates(rowHtml: string) {
  const switches = [...rowHtml.matchAll(/aria-checked="([^"]+)"/g)].map((m) => m[1]);
  const disabled = /aria-disabled="true"|disabled[ =]/.test(rowHtml);
  const forcedBadge = /场景强制/.test(rowHtml);
  return { switches, disabled, forcedBadge };
}

describe("AgentToolsSection builtin panel switches", () => {
  it("local context: Terminal row is forced off, no switch", () => {
    const { switches, forcedBadge } = switchStates(
      renderRow(baseAgent, "local", "Terminal")
    );
    expect(forcedBadge).toBe(true);
    expect(switches).toEqual([]);
  });

  it("terminal context: bash row is forced off, no switch", () => {
    const { switches, forcedBadge } = switchStates(
      renderRow(baseAgent, "terminal", "bash")
    );
    expect(forcedBadge).toBe(true);
    expect(switches).toEqual([]);
  });

  it("local terminal keeps file tools available", () => {
    const { forcedBadge } = switchStates(
      renderRow(baseAgent, "terminal", "read")
    );
    expect(forcedBadge).toBe(false);
    const html = renderToStaticMarkup(
      <AgentToolsSection
        panel="builtin"
        agent={baseAgent}
        onAgentChange={() => {}}
        context="terminal"
      />
    );
    expect(html).toContain("read 工具偏好");
  });

  it("bound terminal keeps file tools available", () => {
    const { forcedBadge } = switchStates(
      renderRow(baseAgent, "terminal-remote", "read")
    );
    expect(forcedBadge).toBe(false);
  });

  it("ordinary chat enables bash by default", () => {
    const { forcedBadge } = switchStates(
      renderRow(baseAgent, "local", "bash")
    );
    expect(forcedBadge).toBe(false);
    const html = renderToStaticMarkup(
      <AgentToolsSection
        panel="builtin"
        agent={baseAgent}
        onAgentChange={() => {}}
        context="local"
      />
    );
    expect(html).toContain("bash 工具偏好");
  });

  it("AskUserQuestion is locked as scene-forced in normal mode (both contexts)", () => {
    for (const context of ["local", "terminal"] as const) {
      const { switches, forcedBadge } = switchStates(
        renderRow(baseAgent, context, "AskUserQuestion")
      );
      // ALWAYS_ENABLED：偏好覆盖不了 → 展示为「场景强制」，无可交互控件。
      expect(forcedBadge).toBe(true);
      expect(switches).toEqual([]);
    }
  });

  it("AskUserQuestion locked state is identical in full-auto", () => {
    const { switches, forcedBadge } = switchStates(
      renderRow({ ...baseAgent, chatMode: "full-auto" }, "local", "AskUserQuestion")
    );
    expect(forcedBadge).toBe(true);
    expect(switches).toEqual([]);
  });

  it("editable tool reflects toolOverrides in local context", () => {
    const html = renderToStaticMarkup(
      <AgentToolsSection
        panel="builtin"
        agent={{ ...baseAgent, toolOverrides: { WebSearch: false } }}
        onAgentChange={() => {}}
        context="local"
      />
    );
    expect(html).toContain("WebSearch 工具偏好");
    expect(html).toContain(">禁用</span>");

    const onHtml = renderToStaticMarkup(
      <AgentToolsSection
        panel="builtin"
        agent={baseAgent}
        onAgentChange={() => {}}
        context="local"
      />
    );
    expect(onHtml).toContain("WebSearch 工具偏好");
  });

  it("Terminal tool is available by default in terminal context", () => {
    const { switches, forcedBadge } = switchStates(
      renderRow(baseAgent, "terminal", "Terminal")
    );
    expect(forcedBadge).toBe(false);
    expect(switches).toEqual([]);

    const html = renderToStaticMarkup(
      <AgentToolsSection
        panel="builtin"
        agent={baseAgent}
        onAgentChange={() => {}}
        context="terminal"
      />
    );
    expect(html).toContain("Terminal 工具偏好");
  });

  it("environment preview lists ordinary chat and bound terminal", () => {
    const renderPreview = (context: "local" | "terminal") =>
      renderToStaticMarkup(
        <AgentToolsSection
          panel="builtin"
          agent={baseAgent}
          onAgentChange={() => {}}
          context={context}
        />
      );
    expect(renderPreview("local")).toContain("普通对话");
    expect(renderPreview("terminal")).toContain("绑定终端");
    expect(renderPreview("local")).not.toContain("SSH 终端");
    expect(renderPreview("local")).not.toContain("本机终端");
  });
});
