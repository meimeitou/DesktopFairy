import { describe, expect, it } from "vitest";
import {
  consumeSettingsOpenFlags,
  getWorkspaceNav,
  openWorkspaceSettings,
  patchWorkspaceNav,
  publishChatRail,
  readSettingsOpen,
  requestCreateAgent,
} from "./workspaceNav";

describe("workspaceNav", () => {
  it("publishes chat topics for the shared rail", () => {
    publishChatRail({
      topics: [{ id: "t1", name: "发布", agentId: "a1", updatedAt: 1, orderKey: 1 }],
      activeTopicId: "t1",
      loadingTopicIds: [],
      awaitingTopicIds: ["t1"],
    });
    expect(getWorkspaceNav().chat.activeTopicId).toBe("t1");
    expect(getWorkspaceNav().chat.awaitingTopicIds).toEqual(["t1"]);
  });

  it("opens settings without dropping the current surface", () => {
    patchWorkspaceNav({ surface: "terminal", settingsOpen: false });
    patchWorkspaceNav({ settingsOpen: true });
    expect(getWorkspaceNav().surface).toBe("terminal");
    expect(getWorkspaceNav().settingsOpen).toBe(true);
  });

  it("keeps the last content surface when a browser tab is shown", () => {
    patchWorkspaceNav({ surface: "terminal", settingsOpen: false });
    patchWorkspaceNav({ surface: "browser", settingsOpen: false });
    expect(getWorkspaceNav().surface).toBe("browser");
    expect(getWorkspaceNav().lastContentSurface).toBe("terminal");
  });

  it("opens create-agent without sending the user to settings", () => {
    patchWorkspaceNav({ surface: "chat", settingsOpen: true });
    requestCreateAgent();
    expect(getWorkspaceNav().settingsOpen).toBe(false);
    expect(getWorkspaceNav().surface).toBe("chat");
  });

  it("consumes one-shot host add and edit flags after settings opens", () => {
    openWorkspaceSettings({ tab: "ssh", addHost: true, hostId: "host-1" });
    expect(readSettingsOpen()).toEqual({ tab: "ssh", addHost: true, hostId: "host-1" });
    consumeSettingsOpenFlags();
    expect(readSettingsOpen()).toEqual({ tab: "ssh", addHost: undefined, hostId: undefined });
  });
});
