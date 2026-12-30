import { useState } from "react";
import { Activity, Copy, CornerDownLeft, MessagesSquare, ShieldCheck, Square, Sparkles, X } from "lucide-react";
import { warning } from "@cherrystudio/ui";
import { ensureBoundTopic } from "../../shared/hostWorkspace";
import { terminalFollowUps, type DevService } from "../../shared/terminalDiagnosis";
import type { TerminalBlocks } from "./terminalBlocks";
import { assistError } from "./terminalTyping";

const api = window.electronAPI;

type ReadyService = Exclude<DevService, { kind: "starting" }>;
export default function DevServerCard({ blocks, info, dismiss, inserted, analyze }: {
  blocks: TerminalBlocks; info: ReadyService; dismiss: () => void;
  inserted: (command: string, epoch: number) => void; analyze: () => void;
}) {
  const { sessionId, tabId, state } = blocks;
  const { port, commandId } = info;
  const target = { sessionId, tabId, commandId, port };
  const [stage, setStage] = useState<"hint" | "check" | "alternative">(info.kind === "listener" ? "alternative" : "hint");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<number>();
  const [error, setError] = useState("");
  const [details, setDetails] = useState(false);
  const running = info.kind === "running";
  const passed = status && status >= 200 && status < 300;
  const url = "http://localhost:" + port + "/";
  const command = running ? "curl -I " + url : info[stage === "check" ? "check" : "alternative"];
  const title = running ? status ? passed ? "验证通过" : "验证未通过" : "开发服务已启动" :
    info.kind === "listener" ? "找到了占用进程" : stage === "alternative" ? "改用 " + (port + 1) + " 启动" : port + " 端口已被占用";
  const summary = running ? status ? url + " 返回 HTTP " + status + "。" :
    "开发服务正在监听 " + port + "。可发起独立的 HEAD 请求，验证时服务会继续运行。" :
    info.kind === "listener" ? info.process + " 进程 " + info.pid + " 正在监听 " + port + "。可以保留它并尝试其他端口。" :
    stage === "check" ? "开发服务启动失败。先查明占用进程，或尝试改用 " + (port + 1) + " 启动。" :
      "保留占用 " + port + " 的进程，用新端口启动开发服务。";
  async function act(action: "verify" | "stop" | "insert" | "chat") {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (action === "chat") {
        const bound = await ensureBoundTopic(tabId);
        await terminalFollowUps.stage({ ...bound, sessionId, label: title, question: [title, summary, command].join("\n") });
        dismiss();
      } else if (action === "insert") {
        if (state?.epoch == null) return;
        await api.invoke("terminal:command:insert", { sessionId, tabId, epoch: state.epoch,
          serviceId: commandId, serviceCommand: stage === "check" ? "check" : "alternative" });
        inserted(command, state.epoch + 1);
      } else {
        const result = await api.invoke("terminal:command:service", { ...target, action });
        if (result?.kind === "running") setStatus(result.status);
      }
    } catch (e) { setError(assistError(e)); }
    finally { setBusy(false); }
  }
  const close = <button aria-label="忽略提示" onClick={dismiss}><X size={15}/></button>;
  if (!running && stage === "hint") return <div className="ta-hint"><Sparkles size={15}/>{title}
    <button onClick={() => setStage("check")}>分析错误</button>
    <button onClick={() => setStage("alternative")}>换端口</button>{close}</div>;
  return <div className="ta-card">
    <div className="ta-row"><ShieldCheck size={16}/><strong>{title}</strong>
      <small>{running ? "独立请求" : stage === "check" ? "只读命令" : "手动回车"}</small>{close}</div>
    <p>{summary}</p>
    {(!status || details) && <div className="ta-row ta-code"><code>{command}</code>
      <button aria-label="复制命令" onClick={() => void navigator.clipboard.writeText(command).catch(() => warning("复制失败"))}><Copy size={14}/></button></div>}
    {error && <p className="ta-warn">{error}</p>}
    <div className="ta-actions">
      {running ? <>
        {!passed && <button disabled={busy} className="ta-primary" onClick={() => act("verify")}><Activity size={14}/>{busy ? "请稍候" : "验证服务"}</button>}
        {status && <button onClick={() => setDetails(!details)}>{details ? "收起记录" : "查看验证记录"}</button>}
        <button disabled={busy} onClick={() => act("stop")} title="向当前开发服务发送 Ctrl+C"><Square size={12}/>停止服务</button>
      </> : <>
        <button className="ta-primary" disabled={busy} onClick={() => act("insert")}><CornerDownLeft size={14}/>{stage === "check" ? "填入检查命令" : "填入新命令"}</button>
        {stage === "check" && <button onClick={() => setStage("alternative")}>改用 {port + 1}</button>}
        <button onClick={analyze}>智能体分析</button>
      </>}
      <button disabled={busy} onClick={() => act("chat")}><MessagesSquare size={14}/>继续对话</button>
    </div>
  </div>;
}
