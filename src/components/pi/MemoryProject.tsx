import { useState } from "react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuPortal, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@cherrystudio/ui";
import { BookOpenText, Check, Ellipsis, FolderGit2, Plus, Server, X } from "lucide-react";
import { memoryAction, useMemory } from "../../shared/piMemory";
import { pluginEntries } from "../../shared/piPlugins";
import { useSettings } from "../../shared/settingsStore";
import { activateWorkspaceTab, clearWorkspaceSplit, closeWorkspaceTab, getWorkspaceTabs, openPiPlugins } from "../../shared/workspaceTabs";
import { NewProject } from "./MemoryDialog";

export default function MemoryProject({ topicId }: { topicId: string }) {
  const [creating, setCreating] = useState(false);
  const enabled = pluginEntries(useSettings().piExtensions)[0].enabled;
  const data = useMemory(enabled);
  if (!enabled || !data) return null;
  const id = data.bindings.find(b => b.topicId === topicId)?.projectId;
  const current = data.projects.find(p => p.id === id);
  const bind = (projectId: string) => memoryAction("bind", { topicId, projectId });
  return <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button className={"memory-project" + (current ? " bound" : "")} title={current?.name ?? "绑定项目"} aria-label="绑定项目">
          <FolderGit2 size={15}/>{current && <span>{current.name}</span>}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuPortal><DropdownMenuContent align="end" collisionPadding={8}>
        <DropdownMenuLabel>绑定项目</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => bind("")}>{!id && <Check size={14}/>}未绑定</DropdownMenuItem>
        {data.projects.map(p => <DropdownMenuItem key={p.id} onSelect={() => bind(p.id)}>
          {id === p.id && <Check size={14}/>}{p.name}
        </DropdownMenuItem>)}
        <DropdownMenuSeparator/>
        <DropdownMenuItem onSelect={() => setCreating(true)}><Plus size={15}/>新建项目</DropdownMenuItem>
      </DropdownMenuContent></DropdownMenuPortal>
    </DropdownMenu>
    {creating && <NewProject close={() => setCreating(false)} done={p => { setCreating(false); void bind(p.id); }}/>}
  </>;
}

export function HostMemoryHeader({ topicId, terminalId, host, create, settings }: {
  topicId: string; terminalId: string; host: { label: string; detail: string }; create: () => void; settings: () => void;
}) {
  function hideChat() {
    const { split } = getWorkspaceTabs();
    if (!split) return;
    const pair = [split.leftTabId, split.rightTabId];
    if (!pair.includes("terminal:" + terminalId) || !pair.includes("chat:" + topicId)) return;
    clearWorkspaceSplit();
    activateWorkspaceTab("terminal:" + terminalId, { restoreHostSplit: false });
    closeWorkspaceTab("chat:" + topicId);
  }
  return <div className="memory-host-heading">
    <span><Server size={17}/></span>
    <div title={host.detail}><strong>{host.label}</strong><small>{host.detail || "已绑定本机终端"}</small></div>
    <MemoryProject topicId={topicId}/>
    <button title="管理记忆" aria-label="管理记忆" onClick={() => openPiPlugins(true)}><BookOpenText size={16}/></button>
    <DropdownMenu>
      <DropdownMenuTrigger asChild><button title="更多操作" aria-label="更多操作"><Ellipsis size={17}/></button></DropdownMenuTrigger>
      <DropdownMenuPortal><DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={create}>新建对话</DropdownMenuItem>
        <DropdownMenuItem onSelect={settings}>智能体设置</DropdownMenuItem>
      </DropdownMenuContent></DropdownMenuPortal>
    </DropdownMenu>
    <button title="收起对话" aria-label="收起对话" onClick={hideChat}><X size={16}/></button>
  </div>;
}
