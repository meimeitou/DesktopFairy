import { describe, it, expect } from "vitest";
import { finalizeSettings, DEFAULT_SETTINGS } from "./settings";
import {
  PERSONAL_ASSISTANT_ID,
  TERMINAL_ASSISTANT_ID,
  HOST_ASSISTANT_ID,
  findAgentById,
  createPersonalAssistantDefaults,
  DEFAULT_SOUL,
  PREVIOUS_PERSONAL_SOULS,
} from "./agent";
import type { AppSettings } from "./settings";

/** Legacy v? settings shape: single `agent` object + top-level chatMode; no `agents` array. */
function legacySettings(legacyAgent: Record<string, unknown>): AppSettings {
  const { agents, ...rest } = DEFAULT_SETTINGS;
  void agents;
  return {
    ...rest,
    agent: legacyAgent,
    chatMode: "auto-edit",
    activeChatAgentId: undefined as unknown as string,
  } as AppSettings;
}

describe("interface theme", () => {
  it("keeps the chosen theme and defaults old settings to light", () => {
    expect(finalizeSettings({ ...DEFAULT_SETTINGS, uiTheme: "dark" }).uiTheme).toBe("dark");
    expect(finalizeSettings({ ...DEFAULT_SETTINGS, uiTheme: undefined }).uiTheme).toBe("light");
  });
});

describe("settings agents migration (finalizeSettings)", () => {
  it("upgrades the shipped personal soul and keeps an edited one", () => {
    const upgraded = finalizeSettings({
      ...DEFAULT_SETTINGS,
      agents: [createPersonalAssistantDefaults({ soul: PREVIOUS_PERSONAL_SOULS[0] }), createPersonalAssistantDefaults({ id: "custom", builtinRole: undefined, soul: "我改过的小雅" })],
    });
    expect(findAgentById(upgraded.agents, PERSONAL_ASSISTANT_ID)?.soul).toBe(DEFAULT_SOUL);
    expect(findAgentById(upgraded.agents, "custom")?.soul).toBe("我改过的小雅");
  });

  it("migrates legacy settings.agent into the personal assistant", () => {
    const next = finalizeSettings(
      legacySettings({
        soul: "旧灵魂",
        user: "老用户",
        providerId: "openai",
        modelName: "gpt-4o-mini",
        disabledToolIds: ["Terminal", "WebSearch"],
        mcpServerIds: ["mcp_1"],
        enabledSkillIds: ["find-skills"],
        maxTurns: 55,
        envVars: { FOO: "bar" },
        chatMode: "plan",
      }),
    );

    expect((next as Record<string, unknown>).agent).toBeUndefined();
    expect((next as Record<string, unknown>).chatMode).toBeUndefined();

    const personal = findAgentById(next.agents, PERSONAL_ASSISTANT_ID);
    expect(personal).toBeDefined();
    expect(findAgentById(next.agents, TERMINAL_ASSISTANT_ID)).toBeUndefined();
    expect(findAgentById(next.agents, HOST_ASSISTANT_ID)).toBeUndefined();
    expect(next.agents).toHaveLength(1);

    expect(personal?.soul).toBe("旧灵魂");
    expect(personal).not.toHaveProperty("user");
    expect(personal?.modelName).toBe("gpt-4o-mini");
    expect(personal?.disabledToolIds).toEqual(["WebSearch"]);
    expect(personal?.mcpServerIds).toEqual(["mcp_1"]);
    expect(personal?.enabledSkillIds).toEqual(["find-skills"]);
    expect(personal?.maxTurns).toBe(55);
    expect(personal?.envVars).toEqual({ FOO: "bar" });
    expect(personal?.chatMode).toBe("plan");
    expect(personal?.toolOverrides).toEqual({});

    expect(next.activeChatAgentId).toBe(PERSONAL_ASSISTANT_ID);
    expect((next as Record<string, unknown>).terminalAgentId).toBeUndefined();
  });

  it("keeps only the original personal assistant built in after reloading copies", () => {
    const original = createPersonalAssistantDefaults({ name: "改名后的助手" });
    const agents = [
      original,
      { ...original, id: "copy", name: "ces", soul: "自定义提示词" },
      { ...original, id: "new", builtinRole: undefined },
    ];
    const saved = finalizeSettings({ ...DEFAULT_SETTINGS, agents: JSON.parse(JSON.stringify(agents)) });
    expect(saved.agents.filter(a => a.builtinRole).map(a => a.id)).toEqual([PERSONAL_ASSISTANT_ID]);
    expect(findAgentById(saved.agents, "copy")).toMatchObject({ name: "ces", soul: "自定义提示词" });
    expect(findAgentById(saved.agents, "new")).toBeDefined();
  });

  it("agents present: keeps them, drops terminal/host assistants, dedupes by id", () => {
    const custom = { ...createPersonalAssistantDefaults(), id: "custom-1", builtinRole: undefined };
    const next = finalizeSettings({
      ...DEFAULT_SETTINGS,
      agents: [
        custom,
        custom,
        { ...createPersonalAssistantDefaults(), id: TERMINAL_ASSISTANT_ID, builtinRole: "terminal-assistant" },
        { id: HOST_ASSISTANT_ID, builtinRole: "host-assistant" } as never,
      ],
      activeChatAgentId: "custom-1",
    });

    const ids = next.agents.map((a) => a.id);
    expect(ids).toContain("custom-1");
    expect(ids.filter((id) => id === "custom-1")).toHaveLength(1);
    expect(ids).toContain(PERSONAL_ASSISTANT_ID);
    expect(ids).not.toContain(TERMINAL_ASSISTANT_ID);
    expect(ids).not.toContain(HOST_ASSISTANT_ID);
    expect(next.activeChatAgentId).toBe("custom-1");
  });

  it("legacy agent migrates even when DEFAULT_SETTINGS fields are spread in", () => {
    const parsed = { agent: { soul: "旧灵魂", chatMode: "full-auto" } };
    const next = finalizeSettings({
      ...DEFAULT_SETTINGS,
      ...parsed,
      agents: undefined as unknown as AppSettings["agents"],
    });
    const personal = findAgentById(next.agents, PERSONAL_ASSISTANT_ID);
    expect(personal?.soul).toBe("旧灵魂");
    expect(personal?.chatMode).toBe("full-auto");
  });

  it("activeChatAgentId pointing at a dropped assistant falls back to personal", () => {
    const next = finalizeSettings({
      ...DEFAULT_SETTINGS,
      activeChatAgentId: TERMINAL_ASSISTANT_ID,
    });
    expect(next.activeChatAgentId).toBe(PERSONAL_ASSISTANT_ID);
  });

  it("corrupt raw agent fields do not survive via the raw-as-fallback path", () => {
    const next = finalizeSettings({
      ...DEFAULT_SETTINGS,
      agents: [
        {
          ...createPersonalAssistantDefaults(),
          envVars: "not-an-object",
          soul: 42,
          maxTurns: "many",
        },
      ],
    });
    const personal = findAgentById(next.agents, PERSONAL_ASSISTANT_ID);
    expect(personal?.envVars).toEqual({});
    expect(typeof personal?.soul).toBe("string");
    expect(personal?.maxTurns).toBe(30);
  });
});
