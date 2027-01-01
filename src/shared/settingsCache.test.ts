import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

function setupCache(raw: string | null, disk: string | null) {
  let saved = raw;
  const invoke = vi.fn();
  vi.stubGlobal("localStorage", {
    getItem: () => saved,
    setItem: (_key: string, value: string) => { saved = value; },
  });
  vi.stubGlobal("window", { electronAPI: { loadSettingsFromDisk: () => disk, invoke } });
  return { invoke, readCache: () => saved };
}

describe("Windows settings persistence", () => {
  it("blocks stale saved SSH logins, retries the latest changes and keeps secrets out of localStorage", async () => {
    const { invoke, readCache } = setupCache(null, "{}");
    Object.assign(window.electronAPI, { isWindows: true });
    const store = await import("./settingsStore");
    invoke.mockResolvedValueOnce({ persisted: false, error: "Windows 凭据加密暂不可用" });
    store.setSettings(prev => ({ ...prev, sshCredentials: [{ id: "id", name: "test", password: "first" }] }));
    await expect(store.flushSavedSshSettings()).rejects.toThrow("主机设置未保存");
    expect(store.canRetrySettingsSave()).toBe(true);
    expect(readCache()).not.toContain("first");
    store.setSettings(prev => ({ ...prev, sshCredentials: [{ id: "id", name: "test", password: "second" }] }));
    invoke.mockResolvedValueOnce({ persisted: true, revision: 2 });
    await store.retrySettingsSave();
    await store.flushSavedSshSettings();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.lastCall?.[1].sshCredentials[0].password).toBe("second");
    expect(readCache()).not.toContain("second");
    expect(store.getSettingsPersistError()).toBeNull();
  });

  it("retries without a pending edit but does not retry a locked profile", async () => {
    const { invoke } = setupCache(null, "{}");
    Object.assign(window.electronAPI, { isWindows: true });
    const store = await import("./settingsStore");
    invoke.mockResolvedValueOnce({ persisted: false, error: "暂不可用" });
    store.setSettings(prev => ({ ...prev, selectionEnabled: false }));
    await store.flushSettingsSave();
    invoke.mockResolvedValueOnce({ persisted: false, retryable: false, error: "暂停保存" });
    await store.retrySettingsSave();
    expect(store.canRetrySettingsSave()).toBe(false);
    await store.retrySettingsSave();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(store.getSettingsPersistError()).toBe("暂停保存");
  });

  it("preserves the existing macOS connection flow on save errors", async () => {
    const { invoke } = setupCache(null, "{}");
    Object.assign(window.electronAPI, { isWindows: false });
    const store = await import("./settingsStore");
    invoke.mockResolvedValueOnce({ persisted: false, error: "Keychain locked" });
    store.setSettings(prev => ({ ...prev, selectionEnabled: false }));
    await expect(store.flushSavedSshSettings()).resolves.toBeUndefined();
    expect(store.getSettingsPersistError()).toBe("Keychain locked");
  });
});

describe("Electron settings cache", () => {
  it("uses the smallest Live2D display when no size or scale has been saved", async () => {
    setupCache(null, null);
    const { loadSettings } = await import("./settings");
    expect(loadSettings()).toMatchObject({ windowWidth: 80, windowHeight: 160, modelScale: 0.5 });
  });

  it("restores the saved Live2D display on startup", async () => {
    const display = { windowWidth: 160, windowHeight: 320, modelScale: 1.5 };
    setupCache(null, JSON.stringify(display));
    const { loadSettings } = await import("./settings");
    expect(loadSettings()).toMatchObject(display);
  });

  it("keeps live credentials available without serializing them to localStorage", async () => {
    const disk = JSON.stringify({
      apiKey: "model-key",
      webSearch: { braveApiKey: "search-key" },
      sshCredentials: [{ id: "ssh", name: "SSH", password: "ssh-password" }],
    });
    const { readCache } = setupCache(disk, disk);
    const settings = await import("./settings");
    expect(settings.loadSettings().providers.some((provider) => provider.apiKey === "model-key")).toBe(true);
    expect(settings.loadSettings().sshCredentials[0].password).toBe("ssh-password");
    for (const secret of ["model-key", "search-key", "ssh-password"]) {
      expect(readCache()).not.toContain(secret);
    }
  });

  it("keeps a local-only legacy copy until main confirms the credential save", async () => {
    const legacy = JSON.stringify({ apiKey: "legacy-key" });
    const { invoke, readCache } = setupCache(legacy, null);
    invoke.mockResolvedValueOnce({ persisted: false, error: "Keychain locked" });
    const settings = await import("./settings");
    const current = settings.loadSettings();
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
    expect(readCache()).toBe(legacy);

    invoke.mockResolvedValueOnce({ persisted: true });
    await settings.saveSettings(current);
    expect(readCache()).not.toContain("legacy-key");
    expect(invoke.mock.lastCall?.[0]).toBe("settings:sync");
  });
});
