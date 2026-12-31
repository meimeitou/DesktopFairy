import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, finalizeSettings, type AppSettings } from "./settings";
import { keyOf, removeProject, resourceCatalog, resourceData, targetOf } from "./resources";
import type { TerminalRailSnapshot } from "./workspaceNav";

const settings = {
  sshHosts: [{ id:"s", name:"server", host:"host", user:"user", port:22, password:"private" }],
  workspaceResources: {
    projects:[{ id:"p", name:"app", hostId:"s", path:"/work" }],
    associations:{ t:"p", localTab:"p" },
    bindings:{"project:p":["a"],"host:s":["b"],"terminal:t":["c"]},
    pins:{topic:{kind:"project",id:"p",hostId:"s",path:"/work",name:"app"}},
  },
} as unknown as AppSettings;
const terminal: TerminalRailSnapshot = {
  sessions:[{ id:"t", hostId:"s",title:"remote" },{ id:"localTab",hostId:"local",title:"local" }],
  activeTabId:"t", topicStatus:{}, groups:[],
};
describe("workspace resources", () => {
  it("loads saved projects even when the configuration has no binding maps yet", () => {
    const { projects } = settings.workspaceResources;
    const partial = { projects } as AppSettings["workspaceResources"];
    expect(finalizeSettings({ ...DEFAULT_SETTINGS, workspaceResources: partial }).workspaceResources)
      .toEqual({ projects, terminalAgents: {}, bindings: {}, associations: {}, pins: {} });
  });

  it("shows hosts without requiring an open terminal, and keeps a single row per session", () => {
    const catalog = resourceCatalog(settings,terminal,id => id === "t" ? "ssh_one" : undefined);
    expect(catalog.hosts.map(h=>h.id)).toEqual(["local","s"]);
    expect(catalog.terminals).toHaveLength(2);
    expect(catalog.terminals[0]).toMatchObject({projectId:"p",offline:false});
    expect(catalog.terminals[1]).toMatchObject({offline:true,projectId:undefined});
    expect(JSON.stringify(catalog)).not.toContain("private");
    expect(targetOf(catalog.terminals[0])).toMatchObject({sessionId:"ssh_one",hostId:"s"});
    expect(targetOf(catalog.terminals[0])).not.toHaveProperty("meta");
  });
  it("keeps independent agent selections and never reinterprets a removed project as a local target", () => {
    const data = resourceData(settings);
    const before = resourceCatalog(settings,terminal,()=>"ssh_one");
    expect([before.projects[0], before.hosts[1], before.terminals[0]].map(r=>data.bindings[keyOf(r)])).toEqual([["a"],["b"],undefined]);
    const after = removeProject(data,"p");
    expect(after.projects).toEqual([]);
    expect(after.associations).toEqual({});
    expect(after.bindings).toEqual({"host:s":["b"]});
    expect(after.terminalAgents).toEqual({t:"c"});
    expect(after.pins.topic).toEqual(data.pins.topic);
    expect(data.projects).toHaveLength(1);
    const orphan = resourceCatalog({...settings,sshHosts:[]},terminal,()=>undefined);
    expect(orphan.projects[0].offline).toBe(true);
  });
});
