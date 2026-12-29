import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Sparkles, X } from "lucide-react";
import { warning } from "@cherrystudio/ui";
import { getWorkspaceNav } from "../../shared/workspaceNav";
import type { Suggestion, SuggestionContext } from "../../shared/terminalDiagnosis";
import type { TerminalBlocks } from "./terminalBlocks";

const api = window.electronAPI;
export default function TerminalCommandComposer({ blocks, focusTerminal, close }: { blocks: TerminalBlocks; focusTerminal: () => void; close: () => void }) {
  const { tabId, sessionId } = blocks;
  const [topic] = useState(() => getWorkspaceNav().chat.topics.find(item => item.terminalTabId === tabId));
  const [selection] = useState(() => blocks.selectionText());
  const [flags, setFlags] = useState({ selection: false, recent: false, cwd: false });
  const [question, setQuestion] = useState("");
  const [preview, setPreview] = useState<SuggestionContext>();
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<Suggestion>();
  const [error, setError] = useState("");
  const [explain, setExplain] = useState(false);
  const request = useRef("");
  const writing = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const topicId = topic?.id;

  useEffect(() => {
    input.current?.focus();
    return () => {
      const generationId = request.current;
      request.current = "";
      if (generationId) void api.invoke("terminal:command:suggest_cancel", { tabId, sessionId, generationId }).catch(() => {});
    };
  }, [tabId, sessionId]);

  useEffect(() => {
    let alive = true;
    void api.invoke("terminal:command:suggest", { tabId, sessionId, topicId, preview: true,
      ...flags, selection: flags.selection ? selection : "" }).then(value => {
      if (alive) setPreview(value);
    }).catch(err => { if (alive) setError(err.message); });
    return () => { alive = false; };
  }, [tabId, sessionId, topicId, flags, selection]);

  async function generate() {
    if (!question.trim() || pending || !preview) return;
    const generationId = crypto.randomUUID();
    request.current = generationId;
    setPending(true);
    setResult(undefined);
    setExplain(false);
    setError("");
    try {
      const next = await api.invoke("terminal:command:suggest", { tabId, sessionId, topicId, generationId,
        question, ...flags, selection: flags.selection ? selection : "", confirmedContext: JSON.stringify(preview) });
      if (request.current === generationId) setResult(next);
    } catch (err) {
      if (request.current === generationId) setError((err as Error).message);
    } finally {
      if (request.current === generationId) setPending(false);
    }
  }
  async function insert() {
    if (writing.current || result?.kind !== "command") return;
    writing.current = true;
    try {
      await api.invoke("terminal:command:insert", { tabId, sessionId, topicId, suggestionId: result.suggestionId, epoch: result.epoch });
      close();
      focusTerminal();
    } catch (err) { setError((err as Error).message); }
    finally { writing.current = false; }
  }
  return <div className="tc-popover tc-composer" role="dialog" aria-label="生成命令" onKeyDown={e => {
    if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); close(); focusTerminal(); }
  }}>
    <div className="tc-row tc-dialog-heading"><Sparkles size={15}/><strong>生成命令</strong>
      <span>{sessionId.startsWith("ssh_") ? "SSH" : "本机"} · {blocks.state?.detectedShell || "Shell"}</span>
      <button aria-label="关闭生成命令" onClick={() => { close(); focusTerminal(); }}><X size={15}/></button>
    </div>
    <div className="tc-row"><input ref={input} type="text" value={question} maxLength={2000}
      placeholder="想在这个终端做什么？" aria-label="命令需求" disabled={pending}
      onChange={e => { setQuestion(e.target.value); setResult(undefined); }}
      onKeyDown={e => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.repeat) { e.preventDefault(); void generate(); }
      }}/>
      {pending ? <button onClick={() => {
        void api.invoke("terminal:command:suggest_cancel", { tabId, sessionId, generationId: request.current }).catch(() => {});
        request.current = ""; setPending(false);
      }}><LoaderCircle size={14}/>取消</button> :
        <button className="tc-cta" disabled={!question.trim() || !preview} onClick={generate}>生成</button>}
    </div>
    <div className="tc-row tc-options">{(["selection", "recent", "cwd"] as const).map(key =>
      <label key={key}><input type="checkbox" checked={flags[key]} disabled={pending || (key === "selection" && !selection)}
        onChange={() => {
          if (key === "selection" && !flags.selection && new TextEncoder().encode(selection).length > 4096) {
            setError("选区超过 4 KiB，请缩小选区"); return;
          }
          setPreview(undefined); setError(""); setFlags({ ...flags, [key]: !flags[key] }); setResult(undefined); }}/>
        {{ selection: "当前选区", recent: "最近命令", cwd: "当前目录" }[key]}</label>)}</div>
    {preview && (flags.cwd || flags.recent || flags.selection) && <pre aria-label="将发送的附加内容">{[
      flags.cwd && ("目录  " + (preview.directory || "未知")),
      flags.recent && (preview.commands?.length ? preview.commands.map(c =>
        (c.completeness === "complete" ? "命令  " : "命令（部分）  ") + c.text).join("\n") : "暂无命令记录"),
      flags.selection && ("选区  " + preview.selection),
    ].filter(Boolean).join("\n")}</pre>}
    {result?.kind === "clarify" && <p>{result.question}</p>}
    {result?.kind === "command" && <>
      <pre className="tc-code">{result.command}</pre>
      {explain && <p>{result.explanation}</p>}
      {result.cautions.map((line, i) => <p key={i}>{line}</p>)}
      <div className="tc-row">
        <button aria-expanded={explain} onClick={() => setExplain(!explain)}>解释</button>
        <button onClick={() => navigator.clipboard.writeText(result.command).catch(() => warning("复制失败"))}>复制</button>
        <span>{blocks.state?.activity === "ready" ? "填入后手动回车" : "终端未就绪"}</span>
        <button className="tc-cta" disabled={blocks.state?.activity !== "ready"} onClick={insert}>填入终端</button>
      </div>
    </>}
    {error && <p role="alert" className="tc-failure">{error}</p>}
  </div>;
}
