import { describe, expect, it } from "vitest";
import { installedPlugin, catalogPlugin, pluginCategory, MEMORY_PATH, MEMORY_PLUGIN, pluginEntries } from "./piPlugins";

describe("Pi plugin management", () => {
  it("matches a versioned scoped package to its listing without changing the install path", () => {
    const entry = { source: "npm:@team/pi-git@1.5.0", path: "/packages/scoped", enabled: false };
    const listing = catalogPlugin({ name: "@team/pi-git", description: "Git tools" });
    expect(installedPlugin(entry)).toMatchObject({ id: listing.id, path: entry.path, source: "npm", enabled: false });
    expect(pluginCategory(listing)).toBe("开发");
  });

  it("distinguishes local and Git sources with matching names", () => {
    const git = installedPlugin({ source: "git:https://example.invalid/team/plugin.git", path: "/packages/plugin", enabled: false });
    const local = installedPlugin({ path: "/work/plugin", enabled: true });
    expect(git.name).toBe(local.name);
    expect(git.id).not.toBe(local.id);
    expect(local).toMatchObject({ source: "本地文件", enabled: true });
  });

  it("shows readable npm descriptions instead of README banners", () => {
    const pkg = { name: "demo", description: '<p><img src="banner.png" alt="logo"></p>' };
    expect(catalogPlugin(pkg).description).toBe("暂无简介");
    expect(catalogPlugin({ ...pkg, description: "<b>Build</b> tools ![logo](logo.png)" }).description).toBe("Build tools");
  });

  it("installs shared memory by default and respects a disabled legacy plugin", () => {
    expect(pluginEntries()).toEqual([{ path: MEMORY_PATH, enabled: true }]);
    expect(pluginEntries([{ path: "bundled:pi-preferences", enabled: false }, { path: "/tmp/module", source: "npm:pi-memory@0.4.2", enabled: true }]))
      .toEqual([{ path: MEMORY_PATH, enabled: false }]);
    expect(pluginCategory(MEMORY_PLUGIN)).toBe("记忆");
    expect(installedPlugin({ path: MEMORY_PATH, enabled: true })).toEqual({ ...MEMORY_PLUGIN, enabled: true });
  });
});
