import { canOpenTerminal } from "../../shared/terminalSupport";
import { useState } from "react";
import { ChevronDown, ChevronRight, Ellipsis, FolderGit2, Monitor, Plus, Server, SquareTerminal } from "lucide-react";
import { railMatches } from "../../shared/workspaceRail";
import { keyOf, type Resource } from "../../shared/resources";
import { more, openResource, show, useResources } from "./actions";

export function ResourceRail({ section, home, query, compareHosts }: {
  section: "host" | "project"; home?: boolean; query: string; compareHosts?: (a: Resource, b: Resource) => number;
}) {
  const { projects, hosts, terminals, nav, data } = useResources();
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  function row(r: Resource, expanded?: boolean) {
    const terminal = r.kind === "terminal";
    const project = r.kind === "project";
    const pin = nav.surface === "chat" ? data.pins[nav.chat.activeTopicId] : null;
    const active = !home && ((nav.surface === r.kind && (terminal ? nav.terminal.activeTabId : nav.resourceId) === r.id) ||
      (terminal && pin?.kind === "terminal" && pin.id === r.id));
    const connected = terminal ? !r.offline : r.hostId === "local" || terminals.some(t => t.hostId === r.id && !t.offline);
    const Icon = project ? FolderGit2 : terminal ? SquareTerminal : r.host ? Server : Monitor;
    const Caret = expanded ? ChevronDown : ChevronRight;
    const dot = <span className={`dot${connected ? "" : " offline"}`} title={connected ? "就绪" : "未连接"} />;
    return <div key={keyOf(r)} onContextMenu={event => more(event, r)}
      className={`rrow flex ${terminal ? "tRow" : project ? "pRow" : "hRow"}${active ? " selected" : ""}`}>
      <button className="rmain" title={r.name + " · " + r.meta} onClick={() => openResource(r)}>
        {project || terminal ? <Icon className={terminal ? "symt" : "symp"} size={terminal ? 13 : 16} /> :
          <span className="hostIcon symh"><Icon size={16} />{dot}</span>}
        <span className="cut">{r.name}</span><span className="grow" />
        {project ? <small>{r.offline ? "失效" : r.host ? "SSH" : "本机"}</small> : terminal ? dot : null}
      </button>
      {r.kind === "host" && canOpenTerminal(r.hostId) && <button className="ico rmenu addSession" title={r.name + " · 新建终端"}
        onClick={() => show("terminal", r)}><Plus size={15} /></button>}
      <button className="ico rmenu" title={r.name + "菜单"} onClick={event => more(event, r)}><Ellipsis size={15} /></button>
      {expanded !== undefined && <button className="ico rmenu treeToggle" title={expanded ? "收起终端" : "展开终端"}
        aria-expanded={expanded} onClick={() => setClosed(prev => ({ ...prev, [r.id]: expanded }))}><Caret size={13} /></button>}
    </div>;
  }
  const matches = (r: Resource) => railMatches(query, r.name, r.meta);
  if (section === "project") {
    const visible = projects.filter(matches);
    return visible.length ? <div className="df-res">{visible.map(r => row(r))}</div> : null;
  }
  return <div className="df-res">{hosts.toSorted(compareHosts).map(h => {
    const children = terminals.filter(t => t.hostId === h.id && (matches(h) || matches(t)));
    if (!matches(h) && !children.length) return null;
    const expanded = children.length ? !!query || !closed[h.id] : undefined;
    return <section className="hostGroup" key={h.id}>
      {row(h, expanded)}
      {expanded && <div className="hostSessions" aria-label={h.name + "的终端"}>
        {children.map(t => row(t))}
      </div>}
    </section>;
  })}</div>;
}
