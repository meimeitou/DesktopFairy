import type { AppSettings } from "./settings";
import { projectHostSelection, type SelectedHost } from "./hostSelection";
import type { TerminalRailSnapshot } from "./workspaceNav";

export type ResourceKind = "project" | "host" | "terminal";
export const kindName = { project: "项目", host: "主机", terminal: "终端" };

export interface Project {
  id: string;
  name: string;
  hostId: string;
  path: string;
  description?: string;
}

export interface ResourceTarget {
  kind: ResourceKind;
  id: string;
  name: string;
  hostId: string;
  host?: SelectedHost;
  path?: string;
  sessionId?: string;
  /** On sent messages, keep the scope visible even after the draft is consumed. */
  once?: true;
}

export interface ResourceData {
  projects: Project[];
  bindings: Record<string, string[]>;
  terminalAgents?: Record<string, string>;
  associations: Record<string, string>;
  pins: Record<string, ResourceTarget>;
}

export interface Resource extends ResourceTarget {
  meta: string;
  description?: string;
  projectId?: string;
  offline?: boolean;
}

export function resourceData(settings: Pick<AppSettings, "workspaceResources">): ResourceData {
  const data = settings.workspaceResources;
  const bindings = { ...data?.bindings };
  const terminalAgents = { ...data?.terminalAgents };
  // Migrate old terminal bindings once. Host and project bindings remain independent.
  for (const key of Object.keys(bindings)) {
    if (!key.startsWith("terminal:")) continue;
    if (bindings[key]?.[0]) terminalAgents[key.slice(9)] ??= bindings[key][0];
    delete bindings[key];
  }
  return {
    terminalAgents, bindings,
    projects: Array.isArray(data?.projects) ? data.projects : [],
    associations: data?.associations ?? {},
    pins: data?.pins ?? {},
  };
}

export function keyOf(r: Pick<ResourceTarget, "kind" | "id">) {
  return `${r.kind}:${r.id}`;
}

// Only public routing fields travel with a message. Never copy SSH credentials.
export function targetOf({ kind, id, name, hostId, host, path, sessionId }: Resource): ResourceTarget {
  return { kind, id, name, hostId, host, path, sessionId };
}

export function resourceCatalog(settings: AppSettings, terminal: TerminalRailSnapshot, session: (id: string) => string | undefined) {
  const data = resourceData(settings);
  const hosts: Resource[] = [{ kind: "host", id: "local", hostId: "local", name: "本机", meta: "本地" }];
  for (const h of settings.sshHosts) {
    hosts.push({ kind: "host", id: h.id, name: h.name, hostId: h.id, host: projectHostSelection(h),
      meta: `${h.user}@${h.host} · ${h.port || 22}` });
  }
  const projects: Resource[] = data.projects.map(p => {
    const host = hosts.find(h => h.id === p.hostId);
    return { ...p, kind: "project", host: host?.host, offline: !host, meta: `${host?.name || "主机已移除"} · ${p.path}` };
  });
  const terminals: Resource[] = (terminal.sessions ?? []).map(t => {
    const host = hosts.find(h => h.id === t.hostId);
    const sessionId = session(t.id);
    const project = projects.find(p => p.id === data.associations[t.id] && p.hostId === t.hostId);
    return {
      kind: "terminal", id: t.id, hostId: t.hostId, name: t.title, host: host?.host,
      projectId: project?.id, path: t.cwd, sessionId, offline: !!t.offline || !host || !sessionId,
      meta: [host?.name || "主机已移除", t.cwd || project?.name].filter(Boolean).join(" · "),
    };
  });
  return { hosts, projects, terminals, all: [...hosts, ...projects, ...terminals] };
}

export function removeProject(data: ResourceData, id: string): ResourceData {
  const bindings = { ...data.bindings };
  delete bindings[`project:${id}`];
  // Keep existing targets as snapshots. A subsequent send must fail if its reference disappeared.
  return { ...data, projects: data.projects.filter(p => p.id !== id), bindings,
    associations: Object.fromEntries(Object.entries(data.associations).filter(([, pid]) => pid !== id)) };
}
