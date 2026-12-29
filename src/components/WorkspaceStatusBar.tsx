import type { WorkbenchController } from "../hooks/useWorkbench";
import { PawPrint, SquareTerminal } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  getWorkspaceNav,
  subscribeWorkspaceNav,
} from "../shared/workspaceNav";
import {
  subscribeWorkspaceStatus,
  type WorkspaceStatus,
} from "../shared/workspaceStatus";
import "./WorkspaceStatusBar.css";

const CHARACTER_LABEL: Record<WorkspaceStatus["character"], string> = {
  idle: "在旁边",
  listening: "在听",
  thinking: "在想",
  done: "刚做完",
};

function useWorkspaceNav() {
  return useSyncExternalStore(subscribeWorkspaceNav, getWorkspaceNav, getWorkspaceNav);
}

export default function WorkspaceStatusBar({ home }: { home?: WorkbenchController }) {
  const nav = useWorkspaceNav();
  const [status, setStatus] = useState<WorkspaceStatus | null>(null);

  useEffect(() => subscribeWorkspaceStatus(setStatus), []);

  if (!status) return null;

  if (home) return (
    <footer className="workspace-status-bar">
      <span className="workspace-status-place">就绪</span>
      <span>{home.agent?.modelName || "未选模型"}</span>
      <button className="wb-paw" onClick={home.togglePet} title={home.prefs.pet ? "隐藏桌宠" : "显示桌宠"}
        aria-pressed={home.prefs.pet}><PawPrint size={14} /></button>
      <span className="workspace-status-tools">{status.runningTools ? `${status.runningTools} 个工具进行中` : "工具空闲"}</span>
      <span className="workspace-status-sessions"><SquareTerminal size={14} /> {status.terminalCount} 个会话</span>
    </footer>
  );

  const place = nav.split
    ? "左右拆分"
    : nav.surface === "terminal"
      ? "主机"
    : nav.surface === "pi"
      ? "Pi 插件"
    : nav.surface === "browser"
        ? "浏览器"
        : CHARACTER_LABEL[status.character];

  return (
    <footer className="workspace-status-bar">
      <span className="workspace-status-place">{place}</span>
      {nav.surface === "chat" && <span>{status.modelName || "未选模型"}</span>}
      {nav.surface === "chat" && status.contextLabel ? <span>{status.contextLabel}</span> : null}
      {nav.surface === "chat" && (
        <span className="workspace-status-tools">{status.runningTools > 0 ? `${status.runningTools} 个工具进行中` : "工具空闲"}</span>
      )}
      {nav.surface === "pi" && <span className="workspace-status-tools">本地对话</span>}
      <span className="workspace-status-sessions"><SquareTerminal size={14} /> {status.terminalCount} 个会话</span>
    </footer>
  );
}
