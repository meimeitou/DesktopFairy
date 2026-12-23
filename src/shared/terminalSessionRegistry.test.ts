import { beforeEach, describe, expect, it } from "vitest";
import {
  getTerminalSessionId,
  resetTerminalSessions,
  setTerminalSession,
  waitForTerminalSession,
} from "./terminalSessionRegistry";

describe("terminalSessionRegistry", () => {
  beforeEach(() => {
    resetTerminalSessions();
  });

  it("stores and clears a tab session", () => {
    setTerminalSession("tab-1", "ssh_1");
    expect(getTerminalSessionId("tab-1")).toBe("ssh_1");
    setTerminalSession("tab-1", null);
    expect(getTerminalSessionId("tab-1")).toBeUndefined();
  });

  it("resolves when a session becomes ready", async () => {
    const pending = waitForTerminalSession("tab-2", 500);
    setTerminalSession("tab-2", "pty_2");
    await expect(pending).resolves.toBe("pty_2");
  });
});

it("ignores stale cleanup from a previous connection", () => {
  setTerminalSession("ssh-tab","ssh_2");
  setTerminalSession("ssh-tab",null,"ssh_1");
  expect(getTerminalSessionId("ssh-tab")).toBe("ssh_2");
  setTerminalSession("ssh-tab",null,"ssh_2");
});
