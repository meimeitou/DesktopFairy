import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Check, Copy, CornerDownLeft, LoaderCircle, MessagesSquare, Plus, Sparkles, X } from "lucide-react";
import { warning } from "@cherrystudio/ui";
import type { AgentConfig, AgentSkillDescriptor } from "../../shared/agent";
import { ensureBoundTopic } from "../../shared/hostWorkspace";
import { terminalFollowUps, type Suggestion, type SuggestionContext } from "../../shared/terminalDiagnosis";
import { getTerminalSessionId } from "../../shared/terminalSessionRegistry";
import AgentAvatar from "../AgentAvatar";
import type { TerminalBlocks } from "./terminalBlocks";
import { assistError, evidenceFor, matchesEcho, type Action, type Draft } from "./terminalTyping";

const api = window.electronAPI;
export type AssistantRequest = { mode: Action; selection?: string; initial?: string; commandId?: string; replace?: Draft };
const prompts = {
  explain: "解释这条命令、参数和可能的影响。",
  fix: "分析错误原因，并给出下一步排查或修复建议。",
  analyze: "分析命令执行结果和需要注意的问题。",
  summary: "总结最近 5 条已完成的命令、执行结果和待办事项。",
};
const labels = { selection: "当前选区", recent: "最近命令", cwd: "当前目录" };

export default function TerminalCommandComposer({ blocks, close, request, agent, topicId, onInserted }: {
  blocks: TerminalBlocks; close: (focus?: boolean) => void; request: AssistantRequest;
  agent?: AgentConfig; topicId?: string; onInserted: (value: string, epoch: number) => void;
}) {
  const { tabId, sessionId } = blocks;
  const { mode, replace } = request;
  const [selection] = useState(() => request.selection ?? blocks.selectionText());
  const [flags, setFlags] = useState({ selection: !!request.selection, recent: false, cwd: false });
  const [question, setQuestion] = useState(request.initial ?? prompts[mode] ?? "");
  const [payload] = useState(() => ({
    tabId, sessionId, topicId, mode,
    commandIds: request.commandId ? [request.commandId] :
      mode === "skill" ? [] : evidenceFor(mode, blocks.history).map(row => row.commandId),
  }));
  const [skills, setSkills] = useState<AgentSkillDescriptor[]>();
  const [preview, setPreview] = useState<SuggestionContext>();
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<Suggestion>();
  const [error, setError] = useState("");
  const [explain, setExplain] = useState(false);
  const [expanded, setExpanded] = useState(payload.commandIds.length > 0);
  const generation = useRef("");
  const writing = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const name = agent?.name || "智能体";
  const avatar = <AgentAvatar className="ta-face" avatar={agent?.avatar ?? ""} seed={agent?.id}/>;
  const missingEvidence = mode in prompts && !payload.commandIds.length;

  useLayoutEffect(() => {
    if (!input.current || input.current.disabled) dialog.current?.focus({ preventScroll: true });
    else input.current.focus();
  }, [pending, result]);

  useLayoutEffect(() => {
    return () => {
      const generationId = generation.current;
      generation.current = "";
      if (generationId) void api.invoke("terminal:command:suggest_cancel", { tabId, sessionId, generationId }).catch(() => {});
    };
  }, [tabId, sessionId]);

  useEffect(() => {
    let alive = true;
    const fail = (e: Error) => { if (alive) setError(assistError(e)); };
    if (mode === "skill") {
      void api.invoke("agent:skills:scan").then(list => {
        if (alive) setSkills(list as AgentSkillDescriptor[]);
      }).catch(fail);
    } else {
      void api.invoke("terminal:command:suggest", { ...payload, preview: true,
        ...flags, selection: flags.selection ? selection : "" }).then(value => {
        if (alive) setPreview(value);
      }).catch(fail);
    }
    return () => { alive = false; };
  }, [mode, payload, flags, selection]);

  async function generate() {
    if (!question.trim() || pending || !preview || missingEvidence) return;
    const generationId = crypto.randomUUID();
    generation.current = generationId;
    setPending(true);
    setResult(undefined);
    setExplain(false);
    setError("");
    try {
      const next = await api.invoke("terminal:command:suggest", { ...payload, generationId,
        question, ...flags, selection: flags.selection ? selection : "", confirmedContext: JSON.stringify(preview) });
      if (generation.current === generationId) setResult(next);
    } catch (err) {
      if (generation.current === generationId) setError(assistError(err));
    } finally {
      if (generation.current === generationId) setPending(false);
    }
  }
  async function insert() {
    if (writing.current || result?.kind !== "command") return;
    writing.current = true;
    try {
      if (replace) {
        if (replace.epoch !== result.epoch || !matchesEcho(blocks.term, replace.value)) throw Error("输入已变化，请重新确认");
        await api.invoke("terminal:command:edit", { tabId, sessionId, epoch: result.epoch, before: replace.value, after: result.command });
      } else {
        await api.invoke("terminal:command:insert", { tabId, sessionId, topicId, suggestionId: result.suggestionId, epoch: result.epoch });
      }
      onInserted(result.command, result.epoch + 1);
    } catch (err) { setError(assistError(err)); }
    finally { writing.current = false; }
  }
  async function follow(skillId?: string) {
    if (writing.current || getTerminalSessionId(tabId) !== sessionId) return;
    writing.current = true;
    try {
      const bound = await ensureBoundTopic(tabId);
      if (topicId && bound.topicId !== topicId) throw Error("绑定对话已切换");
      const reply = result?.kind === "answer" ? result.text : result?.kind === "clarify" ? result.question :
        result && [result.explanation, result.command, ...result.cautions].join("\n");
      const text = skillId ? "" : [question, context && "终端上下文\n" + context, reply && "终端助手建议（尚未执行）\n" + reply].filter(Boolean).join("\n\n");
      await terminalFollowUps.stage({ ...bound, sessionId, skillId, label: "终端助手", question: text });
      close(false);
    } catch (err) { warning(assistError(err)); }
    finally { writing.current = false; }
  }
  const context = [
    ...(preview?.evidence ?? []).map(row => [row.text, row.exitCode != null ? "退出 " + row.exitCode : "", ...row.warnings].filter(Boolean).join("\n")),
    flags.cwd && ("目录  " + (preview?.directory || "未知")),
    flags.recent && (preview?.commands?.map(c => (c.completeness === "complete" ? "命令  " : "命令（部分）  ") + c.text).join("\n") || "暂无命令记录"),
    flags.selection && preview?.selection,
  ].filter(Boolean).join("\n");
  const dismiss = <button className="ta-close" aria-label="关闭终端助手" onClick={() => close()}><X size={15}/></button>;
  const next = <button className="ta-outline" onClick={() => follow()}><MessagesSquare size={14}/>继续对话</button>;
  const ready = replace ? blocks.state?.activity === "editing" : blocks.state?.activity === "ready";
  const title = { ask: "终端助手", cmd: "命令建议", explain: "命令解释", fix: "错误分析", analyze: "结果分析", summary: "会话总结", skill: "智能体技能" }[mode];
  return <div className="terminal-command-bar ta-composer-wrap">
    <div ref={dialog} tabIndex={-1} className="tc-composer" role="dialog" aria-label={mode === "cmd" ? "生成命令" : "终端助手"}
      onKeyDown={e => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); close(); }
      }}>
      {mode === "skill" ? <div className="ta-card">
        <div className="ta-row">{avatar}<strong>选择技能加入主机对话</strong>{dismiss}</div>
        {skills ? skills.length ? skills.map(skill => <button key={skill.id} className="ta-item" title={skill.description}
          onClick={() => follow(skill.id)}><Sparkles size={15}/>{skill.name}<small>/{skill.id}</small></button>) : <p>没有可用技能，请先在设置中添加。</p> : !error && <LoaderCircle className="ta-spin" size={15}/>}
      </div> : result ? <div className="ta-card">
        <div className="ta-row">{avatar}<strong>{title}</strong><small>{name}{result.kind === "command" && " · 手动回车"}</small>{dismiss}</div>
        <div className="ta-source">{payload.commandIds.length ? "来源　" + (preview?.evidence ?? []).map(row => row.text.split("\n")[0]).join(" · ") : question}</div>
        {result.kind !== "command" ? <p>{result.kind === "answer" ? result.text : result.question}</p> : result.summary && <p>{result.summary}</p>}
        {result.kind === "command" && <>
          <div className="ta-row ta-code"><code className="tc-code">{result.command}</code>
            <button aria-label="复制命令" onClick={() => void navigator.clipboard.writeText(result.command).catch(() => warning("复制失败"))}><Copy size={14}/></button>
          </div>
          {result.cautions.map((line, n) => <p key={n} className="ta-warn">{line}</p>)}
          {explain && <p>{result.explanation}</p>}
        </>}
        <div className="ta-actions">
          {result.kind === "command" && <>
            <button className="ta-primary" disabled={!ready} onClick={insert}><CornerDownLeft size={14}/>{ready ? "填入终端" : "终端未就绪"}</button>
            <button onClick={() => setExplain(!explain)}>{explain ? "收起解释" : "解释"}</button>
          </>}
          {next}
          <button onClick={() => { setResult(undefined); setError(""); requestAnimationFrame(() => input.current?.focus()); }}>修改问题</button>
        </div>
      </div> : <div className="ta-ask">
        <div className="ta-row ta-field">{avatar}<strong>{mode === "cmd" ? "生成命令" : mode === "ask" ? name : title}</strong>
          <input ref={input} type="text" value={question} maxLength={2000} disabled={pending || missingEvidence}
            aria-label="命令需求" placeholder={mode === "cmd" ? "想在这个终端做什么？" : "输入问题，回车发送"}
            onChange={event => { setQuestion(event.target.value); if (preview) setError(""); }}
            onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.repeat) { e.preventDefault(); void generate(); } }}/>
          {dismiss}
          {pending ? <button onClick={() => close()}><LoaderCircle className="ta-spin" size={15}/>取消</button> :
          <button className="ta-primary" aria-label="生成" disabled={!preview || !question.trim() || missingEvidence} onClick={generate}>
            <ArrowUp size={16}/><span className="ta-submit-label">生成</span>
          </button>}
        </div>
        {missingEvidence ? <p>{mode === "fix" ? "没有可用的失败记录" : "暂无已完成的命令，请选中输出后提问"}</p> :
          <><div className="tc-options ta-actions">附加上下文
            {(["selection", "recent", "cwd"] as const).map(key =>
              <label key={key} data-active={flags[key]} hidden={key === "selection" && !selection}>
                <input type="checkbox" checked={flags[key]} disabled={pending || (key === "selection" && !selection)}
                  onChange={() => {
                    setPreview(undefined); setError(""); setExpanded(true);
                    setFlags({ ...flags, [key]: !flags[key] });
                  }}/>
                {flags[key] ? <Check size={13}/> : <Plus size={13}/>}{labels[key]}</label>)}
            {context && <button onClick={() => setExpanded(!expanded)}>{expanded ? "收起" : "预览"}</button>}
          </div>
          {preview && expanded && context && <pre aria-label="将发送的附加内容">{context}</pre>}
          {!pending && !payload.commandIds.length && <div className="ta-actions">
            {["查看内存占用最高的进程", "检查 5173 端口占用"].map(t =>
              <button key={t} onClick={() => { setQuestion(t); input.current?.focus(); }}><Sparkles size={13}/>{t}</button>)}
          </div>}
          </>
        }
      </div>}
      {error && <div role="alert" className="ta-error">{error}</div>}
    </div>
  </div>;
}
