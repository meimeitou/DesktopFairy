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
