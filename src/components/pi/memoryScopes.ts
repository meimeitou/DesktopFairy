import { Bot, FolderGit2, Globe2, Server } from "lucide-react";
import type { MemoryData, Scope } from "../../shared/piMemory";

export const scopeInfo = {
  global: { name: "全局共享", icon: Globe2, color: "purple" },
  agent: { name: "指定智能体", icon: Bot, color: "blue" },
  project: { name: "指定项目", icon: FolderGit2, color: "gold" },
  host: { name: "指定主机", icon: Server, color: "mint" },
};
export const scopes = Object.keys(scopeInfo) as Scope[];

export function targets(data: MemoryData, scope: Scope) {
  return scope === "global" ? [] : data[scope === "agent" ? "agents" : scope === "project" ? "projects" : "hosts"];
}
