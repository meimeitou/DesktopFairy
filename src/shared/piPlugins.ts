import type { AppSettings } from "./settings";

export type PluginEntry = NonNullable<AppSettings["piExtensions"]>[number];
export interface PiPackage { name: string; description: string }
export interface SearchResults { packages: PiPackage[]; source: "catalog" | "npm" }
export type Plugin = {
  id: string;
  name: string;
  description: string;
  source: string;
  path: string;
  enabled: boolean;
  builtin?: boolean;
};

export const MEMORY_ID = "pi-memory";
export const MEMORY_PATH = "bundled:pi-memory";
export const MEMORY_PLUGIN: Plugin = {
  id: MEMORY_ID, name: "共享记忆", description: "让不同智能体、本地对话和主机对话按范围共享记忆。",
  source: "DesktopFairy 随附", path: MEMORY_PATH, enabled: true,
};

export function pluginEntries(entries: PluginEntry[] = []): PluginEntry[] {
  const memory = (p: PluginEntry) => p.path === MEMORY_PATH || p.path === "bundled:pi-preferences"
    || /^npm:pi-memory(?:@|$)/.test(p.source ?? "");
  return [{ path: MEMORY_PATH, enabled: (entries.find(p => p.path === MEMORY_PATH) ?? entries.find(memory))?.enabled !== false }, ...entries.filter(p => !memory(p))];
}

export const BUILTIN_PLUGINS: Plugin[] = [
  { id: "todo", name: "待办列表", description: "管理任务清单，使用范围由智能体的工具设置控制。" },
  { id: "pi-web-core", name: "网页搜索", description: "为智能体的网络工具提供网页搜索与读取。" },
  { id: "Pi MCP", name: "Pi MCP", description: "在智能体绑定了 MCP 服务后加载工具。" },
].map(plugin => ({ ...plugin, path: plugin.id, enabled: true, builtin: true, source: "DesktopFairy 内置" }));

export function packageId(source: string) {
  return source.replace(/^npm:/, "").replace(/@[^/@]+$/, "");
}

export function installedPlugin(entry: PluginEntry): Plugin {
  if (entry.path === MEMORY_PATH) return { ...MEMORY_PLUGIN, enabled: entry.enabled };
  const source = entry.source || entry.path;
  const npm = source.startsWith("npm:");
  const id = npm ? packageId(source) : source;
  return {
    id, name: npm ? id : source.split(/[\\/]/).pop()?.replace(/\.git$/, "") || source,
    path: entry.path, enabled: entry.enabled, description: source,
    source: npm ? "npm" : entry.source ? "Git" : "本地文件",
  };
}

export function catalogPlugin(pkg: PiPackage): Plugin {
  // Some npm descriptions are just a README banner. Never render package markup.
  const description = pkg.description
    .replace(/<\/?[a-z][^<>]*>/gi, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\s+/g, " ").trim() || "暂无简介";
  return { id: pkg.name, name: pkg.name, description, source: "npm", path: "npm:" + pkg.name, enabled: false };
}

export const categories = ["全部", "开发", "效率", "记忆"] as const;
export function pluginCategory(p: Plugin) {
  const text = p.name + " " + p.description;
  if (/memory|remember|preferences|notes|记忆|笔记/i.test(text)) return "记忆";
  if (/git|code|commit|branch|review|terminal|shell|debug|test|代码|终端/i.test(text)) return "开发";
  return "效率";
}
