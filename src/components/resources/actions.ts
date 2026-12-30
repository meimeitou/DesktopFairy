import { useEffect, useState, useSyncExternalStore } from "react";
import { getChatAgents } from "../../shared/settings";
import { setSettings, getSettingsSnapshot, useSettings, flushSettingsSave } from "../../shared/settingsStore";
import { getWorkspaceNav, selectChatTopic, subscribeWorkspaceNav } from "../../shared/workspaceNav";
import { requestOpenTerminalSession, waitForChatTopic, waitForTerminalTab } from "../../shared/hostWorkspace";
import { bindWorkspaceSplit, openWorkspaceTab } from "../../shared/workspaceTabs";
import { getTerminalSessionId, subscribeTerminalSessions } from "../../shared/terminalSessionRegistry";
import { resourceCatalog, resourceData, keyOf, targetOf, type Resource, type ResourceData, type ResourceTarget } from "../../shared/resources";

export function useResources() {
  const settings = useSettings();
  const nav = useSyncExternalStore(subscribeWorkspaceNav, getWorkspaceNav);
  useSyncExternalStore(subscribeTerminalSessions, () =>
    nav.terminal.sessions?.map(t => getTerminalSessionId(t.id)).join("|") || "");
  const data = resourceData(settings);
  const agents = getChatAgents(settings);
  const members = (r: Resource) => agents.filter(a => data.bindings[keyOf(r)]?.includes(a.id));
  const catalog = resourceCatalog(settings, nav.terminal, getTerminalSessionId);
  return { ...catalog, data, nav, members, agents };
}

export function updateResources(update: (data: ResourceData) => ResourceData) {
  setSettings(prev => ({ ...prev, workspaceResources: update(resourceData(prev)) }));
}

export function pinResource(topicId: string, target?: ResourceTarget) {
  if (!topicId) return;
  updateResources(data => {
    const pins = { ...data.pins };
    if (target) pins[topicId] = target;
    else delete pins[topicId];
    return { ...data, pins };
  });
}

export type Action = "menu" | "termAgents" | "link" | "choose" | "terminal" | "project" | "host" | "files" | "relate" |
  "rename" | "remove" | "duplicate" | "end" | "reconnect" | "error";
export interface DialogState {
  action: Action;
  resource?: Resource;
  path?: string;
  x?: number;
  y?: number;
  error?: string;
}
export function show(action: Action, resource?: Resource, options?: Partial<DialogState>) {
  window.dispatchEvent(new CustomEvent("workspace:resource", { detail: { action, resource, ...options } }));
}
export function more(event: React.MouseEvent, resource: Resource) {
  event.preventDefault();
  event.stopPropagation();
  const rect = event.currentTarget.getBoundingClientRect();
  show("menu", resource, { x: event.clientX || rect.left, y: event.clientY || rect.bottom });
}
export function failure(error: unknown) {
  show("error", undefined, { error: error instanceof Error ? error.message : String(error) });
}

export function openResource(r: Resource) {
  openWorkspaceTab(r.kind, r.id);
}

export function terminalAction(id: string, action: string, value?: string) {
  window.dispatchEvent(new CustomEvent("terminal:manage", { detail: { id, action, value } }));
}

function connectTarget(hostId: string) {
  return hostId === "local" ? { kind: "local" as const } : { kind: "host" as const, hostId };
}

export async function newTerminal(title: string, hostId: string, cwd: string, agents: string[], projectId?: string) {
  const opened = await requestOpenTerminalSession(connectTarget(hostId), { title, cwd: cwd || undefined });
  updateResources(data => ({
    ...data, bindings: { ...data.bindings, [`terminal:${opened.tabId}`]: agents },
    associations: projectId ? { ...data.associations, [opened.tabId]: projectId } : data.associations,
  }));
  await waitForTerminalTab(opened.tabId);
  openWorkspaceTab("terminal", opened.tabId);
}

export async function talk(r: Resource, agentId?: string) {
  const settings = getSettingsSnapshot();
  const agents = getChatAgents(settings);
  const selected = agents.filter(a => resourceData(settings).bindings[keyOf(r)]?.includes(a.id));
  if (!agentId && selected.length !== 1) return show("choose", r);
  const agent = agentId ? agents.find(a => a.id === agentId) : selected[0];
  if (!agent) throw new Error("智能体已移除");
  if (r.kind === "terminal" && r.offline) return show("reconnect",r);
  if (r.offline) throw new Error("操作对象不可用，请先重新连接");
  if (r.kind === "terminal") {
    if (!r.sessionId || getTerminalSessionId(r.id) !== r.sessionId) throw new Error("终端会话已切换，请重新选择");
  }
  const result = await window.electronAPI.invoke("chat:topics:create", {
    name: r.name+" · 对话", agentId: agent.id, chatMode: agent.chatMode, knowledgeBaseIds: agent.knowledgeBaseIds,
  }) as { ok: boolean; topic?: { id: string }; error?: string };
  if (!result?.ok || !result.topic) throw new Error(result?.error || "创建对话失败");
  const id = result.topic.id;
  pinResource(id, targetOf(r));
  window.dispatchEvent(new CustomEvent("chat:topics-changed"));
  await Promise.all([waitForChatTopic(id), flushSettingsSave()]);
  if (r.kind === "terminal" && getTerminalSessionId(r.id) === r.sessionId) {
    openWorkspaceTab("terminal",r.id,false);
    openWorkspaceTab("chat",id,false);
    bindWorkspaceSplit("chat:"+id, "terminal:"+r.id, "left");
  } else selectChatTopic(id);
}

export interface Entry { name: string; directory: boolean; size?: number }
export interface Listing { path: string; entries: Entry[]; branch?: string }
export interface Metrics { cpu: number; memory: number; disk: number; account?: string }
export async function resourceRequest<T>(hostId: string, path = "", action = "list") {
  const result = await window.electronAPI.invoke("resource:inspect", { hostId, path, action }) as T & { error?: string };
  if (result?.error) throw new Error(result.error);
  return result;
}

export function useFiles(hostId: string, path: string, enabled = true, action: "list" | "directories" = "list", delay = 0) {
  const key = enabled ? JSON.stringify([hostId,path,action]) : "";
  const [result,setResult] = useState<{key:string; list?:Listing; error?:string}>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const load = () => resourceRequest<Listing>(hostId, path, action).then(list => {
      if (active) setResult({key,list});
    }, e => { if (active) setResult({key,error:e.message}); });
    const timer = delay ? window.setTimeout(load, delay) : undefined;
    if (!delay) void load();
    return () => { active = false; clearTimeout(timer); };
  }, [hostId,path,enabled,key,action,delay]);
  return result?.key === key ? {list:result.list,error:result.error} : {list:undefined,error:""};
}
