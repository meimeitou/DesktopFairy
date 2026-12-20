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

export default function WorkspaceStatusBar() {
  const nav = useWorkspaceNav();
  const [status, setStatus] = useState<WorkspaceStatus | null>(null);

  useEffect(() => subscribeWorkspaceStatus(setStatus), []);

  if (!status) return null;

  const place = nav.split
    ? "左右拆分"
    : nav.surface === "terminal"
      ? "主机"
    : nav.surface === "browser"
        ? "浏览器"
        : CHARACTER_LABEL[status.character];

  return (
    <footer className="workspace-status-bar">
      <span>{place}</span>
      {nav.surface === "chat" && <span>{status.modelName || "未选模型"}</span>}
      {nav.surface === "chat" && status.contextLabel ? <span>{status.contextLabel}</span> : null}
      {nav.surface === "chat" && (
        <span>{status.runningTools > 0 ? `${status.runningTools} 个工具进行中` : "没有运行中的工具"}</span>
      )}
      <span>{status.terminalCount} 个会话</span>
    </footer>
  );
}
