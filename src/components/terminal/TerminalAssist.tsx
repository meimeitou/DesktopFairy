import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowRight, Blocks, BookOpenText, ChartNoAxesCombined, Check, CornerDownLeft, History, ListChecks,
  LoaderCircle, Sparkles, SpellCheck2, SquareTerminal, Undo2, Wrench, X } from "lucide-react";
import { warning } from "@cherrystudio/ui";
import AgentAvatar from "../AgentAvatar";
import type { AgentConfig } from "../../shared/agent";
import type { DraftWriteResult } from "../../shared/terminalDiagnosis";
import type { TerminalAssistOptions } from "../../shared/terminalSettings";
import type { TerminalBlocks } from "./terminalBlocks";
import TerminalCommandComposer, { type AssistantRequest } from "./TerminalCommandComposer";
import { assistError, canComplete, correction, draftAfterWrite, historyMatches, matchesEcho, matchSlash, trackInput, type Draft, type FillDraft } from "./terminalTyping";
import DevServerCard from "./DevServerCard";
import { useDevService } from "./useDevService";
import "./TerminalAssist.css";

const api = window.electronAPI;
const icons = { ask: Sparkles, cmd: SquareTerminal, explain: BookOpenText, fix: Wrench, analyze: ChartNoAxesCombined, summary: ListChecks, skill: Blocks };
type Choice = { command: string; suggestionId?: string };

export type AssistController = {
  key: (e: KeyboardEvent) => boolean;
  data: (data: string) => string;
  open: (request: AssistantRequest) => void;
};

// Position in the live xterm grid, independently of the terminal's font, scrollback,
// split ratio, SFTP sidebar and zoom. Never inject overlay text into the buffer.
function useCursor(blocks: TerminalBlocks, active: boolean, pinned: boolean, draft?: Draft) {
  const anchor = useRef<HTMLDivElement>(null);
  const [echo, setEcho] = useState<Draft>();
  useLayoutEffect(() => {
    const el = anchor.current;
    const viewport = el?.parentElement;
    const { term } = blocks;
    const screen = term.element?.querySelector<HTMLElement>(".xterm-screen");
    if (!active || !el || !screen || !viewport) return;
    const update = () => {
      const buf = term.buffer.active;
      const grid = screen.getBoundingClientRect();
      const rect = viewport.getBoundingClientRect();
      const width = grid.width / term.cols, height = grid.height / term.rows;
      const cursorY = grid.top - rect.top + (buf.cursorY + buf.baseY - buf.viewportY) * height;
      const offscreen = pinned && (cursorY < 0 || cursorY + height > rect.height);
      const y = offscreen ? rect.height - height - 6 : cursorY;
      const x = offscreen ? 32 : grid.left - rect.left + buf.cursorX * width;
      const inside = y >= 0 && y < rect.height && buf.type === "normal" && grid.width > 0;
      el.hidden = !inside;
      const valid = inside && draft && matchesEcho(term, draft.value) ? draft : undefined;
      setEcho(valid);
      if (!inside) return;
      el.style.setProperty("--ta-x", x + "px");
      el.style.setProperty("--ta-y", y + "px");
      el.style.setProperty("--ta-h", height + "px");
      el.style.setProperty("--ta-cell", width + "px");
      const panel = el.querySelector<HTMLElement>(".ta-panel");
      if (!panel) return;
      const below = rect.height - y - height - 12;
      const above = y - 12;
      const flip = panel.scrollHeight > below && above > below;
      panel.style.maxHeight = Math.max(0, flip ? above : below) + "px";
      panel.style.top = (flip ? y - panel.offsetHeight - 6 : y + height + 6) + "px";
      panel.style.left = Math.max(6, Math.min(x - 22, rect.width - panel.offsetWidth - 8)) + "px";
    };
    let frame = 0;
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); });
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(viewport);
    observer.observe(screen);
    const panel = el.querySelector<HTMLElement>(".ta-panel");
    if (panel) observer.observe(panel);
    const subs = [term.onWriteParsed(update), term.onScroll(update), term.onResize(schedule)];
    update();
    return () => { cancelAnimationFrame(frame); observer.disconnect(); subs.forEach(sub => sub.dispose()); };
  }, [active, blocks, pinned, draft]);
  return { anchor, echoed: !!draft && echo === draft };
}

function useSuggestions(blocks: TerminalBlocks, agentId: string | undefined, topicId: string | undefined, draft: Draft | undefined,
  prefs: TerminalAssistOptions, once: boolean) {
  const { sessionId, tabId } = blocks;
  const [found, setFound] = useState<{ draft: Draft; choices: Choice[]; waiting?: boolean; message?: string }>();
  useEffect(() => {
    if (!draft || !draft.value.trim() || draft.undo != null) return;
    const { value, epoch } = draft;
    const ai = (prefs.ai || once) && canComplete(value, !once);
    const target = { tabId, sessionId };
    const generationId = crypto.randomUUID();
    let sent = false, stopped = false, waiting = ai, message = "";
    let local: string[] = [], suggestion: Choice | undefined;
    const publish = () => {
      if (stopped) return;
      const choices: Choice[] = local.filter(command => command !== suggestion?.command).map(command => ({ command }));
      if (suggestion) choices.unshift(suggestion);
      setFound({ draft, choices: choices.slice(0, 3), waiting, message });
    };
    const historyTimer = setTimeout(async () => {
      if (!prefs.history || stopped) return;
      try {
        const page = await api.invoke("terminal:command:library", { ...target, action: "list", query: value, all: false, favorites: false, offset: 0 });
        if (page.epoch === epoch) local = historyMatches(value, page.rows);
      } catch { /* A locked library must never interfere with input. */ }
      publish();
    }, 95);
    const aiTimer = setTimeout(async () => {
      if (!ai || stopped) return;
      sent = true;
      publish();
      try {
        const response = await api.invoke("terminal:command:suggest", { ...target, agentId, topicId, mode: "complete", generationId,
          epoch, question: value, confirmedContext: "{}" });
        if (response.kind === "command" && response.epoch === epoch && response.command.startsWith(value)) {
          suggestion = { command: response.command, suggestionId: response.suggestionId };
        }
      } catch (e) {
        if (once) message = assistError(e);
      }
      waiting = false;
      publish();
    }, once ? 0 : 750);
    return () => {
      stopped = true;
      clearTimeout(historyTimer);
      clearTimeout(aiTimer);
      if (sent) void api.invoke("terminal:command:suggest_cancel", { ...target, generationId }).catch(() => {});
    };
  }, [draft, prefs.ai, prefs.history, once, sessionId, tabId, topicId, agentId]);
  return found?.draft === draft ? found : undefined;
}

export default function TerminalAssist({ blocks, active, prefs, agent, topicId }: {
  blocks: TerminalBlocks; active: boolean; prefs: TerminalAssistOptions; agent?: AgentConfig; topicId?: string;
}) {
  useSyncExternalStore(blocks.subscribe, blocks.snapshot);
  const { state, term, sessionId, tabId } = blocks;
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Draft>();
  const [selected, setSelected] = useState(-1);
  const [once, setOnce] = useState(false);
  const [confirmAI, setConfirmAI] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [request, setRequest] = useState<AssistantRequest>();
  const [dismissed, setDismissed] = useState("");
  // Native input can arrive multiple times within one React commit.
  const typed = useRef<Draft>(undefined);
  const pendingWrite = useRef<Promise<DraftWriteResult>>(undefined);
  const slash = useRef("");
  const locked = useRef<number>(undefined);
  const activity = state?.activity;
  const available = blocks.normal && !blocks.menu && !["password", "interactive", "closed", "recovering"].includes(activity ?? "");
  const idle = activity === "ready" && state?.integrated && !state.current;
  const service = useDevService(blocks, prefs.analysis && active && available);
  const anchored = !!(request || query || draft || service || state?.incident?.id);
  const { anchor, echoed } = useCursor(blocks, active && available && anchored, !!request, draft);
  const value = draft?.value || "";
  const editing = active && available && !request && !hidden && echoed && activity === "editing";
  const fix = editing && prefs.correction && draft?.undo == null ? correction(value) : undefined;
  const natural = editing && prefs.natural && /^[\p{Script=Han}].{2,}/u.test(value);
  const candidates = useSuggestions(blocks, agent?.id, topicId, editing && !fix && !natural ? draft : undefined, prefs, once);
  const options = candidates?.choices ?? [];
  const list = query ? matchSlash(query) : [];
  const count = list.length || options.length;
  const index = selected >= 0 && selected < count ? selected : 0;
  const name = agent?.name || "智能体";
  const incident = state?.incident;
  const showService = service && dismissed !== service.commandId && !request && !query && !draft;
  const offer = prefs.analysis && idle && !request && !query && !draft && !blocks.selected && incident?.id &&
    !incident.muted && incident.id !== dismissed && dismissed !== incident.anchorId && incident.anchorId === state.latest?.commandId;
  const showAI = editing && !fix && !natural && draft?.undo == null && !prefs.ai && canComplete(value, false);
  const complete = confirmAI ? undefined : options[index];

  function track(next?: Draft) {
    pendingWrite.current = undefined;
    typed.current = next;
    setDraft(next);
    setSelected(-1);
    setHidden(false);
    setOnce(false);
    setConfirmAI(false);
  }
  function menu(text: string) {
    slash.current = text;
    setQuery(text);
    setSelected(-1);
  }
  function close(focus = true) {
    pendingWrite.current = undefined;
    if (showService) setDismissed(service.commandId);
    else if (offer && incident.id) setDismissed(incident.id);
    menu("");
    setHidden(true);
    setRequest(undefined);
    setConfirmAI(false);
    if (focus && active) term.focus();
  }
  function open(next: AssistantRequest) {
    if (!available || !active) return;
    pendingWrite.current = undefined;
    menu("");
    setHidden(true);
    setConfirmAI(false);
    setRequest(next);
  }
  const fillDraft: FillDraft = async (command, source) => {
    if (pendingWrite.current) return;
    const target = { sessionId, tabId, epoch: source.epoch };
    let write: Promise<DraftWriteResult>;
    if ("replace" in source) {
      const before = source.replace;
      if (typed.current !== before || before.epoch !== source.epoch || !matchesEcho(term, before.value)) {
        throw Error("输入已变化，请重新确认");
      }
      if (!request) { track(); term.focus(); }
      write = api.invoke("terminal:command:edit", { ...target, before: before.value, after: command, suggestionId: source.suggestionId });
    } else {
      write = api.invoke("terminal:command:insert", { sessionId, tabId, ...source });
    }
    pendingWrite.current = write;
    try {
      const result = await write;
      // A new key (including a navigation key) invalidates a pending reply.
      if (pendingWrite.current !== write || term.options.disableStdin || !blocks.normal ||
        (blocks.state?.epoch ?? 0) > result.epoch) return;
      if (request || showService) close();
      track(draftAfterWrite(command, source, result));
    } finally {
      if (pendingWrite.current === write) pendingWrite.current = undefined;
    }
  };
  async function accept({ command, suggestionId }: Choice, undo = false) {
    if (!draft || typed.current !== draft || !editing || !blocks.normal) return;
    try { await fillDraft(command, { epoch: draft.epoch, replace: draft, suggestionId, undo }); }
    catch (e) { warning(assistError(e)); }
  }
  function choose(n: number) {
    if (list[n]) open({ mode: list[n][0] });
    else if (options[n]) void accept(options[n]);
  }

  useLayoutEffect(() => blocks.subscribe(() => {
    const current = blocks.state;
    const activity = current?.activity;
    if (activity !== "ready" && activity !== "editing" || !blocks.normal) {
      pendingWrite.current = undefined;
      if (typed.current) track();
      if (slash.current) menu("");
    }
    if (!blocks.normal || blocks.menu || ["password", "interactive", "closed", "recovering"].includes(activity ?? "")) {
      setRequest(undefined);
      setConfirmAI(false);
    }
    if (activity === "ready" && current?.epoch !== locked.current) {
      locked.current = undefined;
      if (typed.current && current?.epoch != null && current.epoch > typed.current.epoch) track();
    }
  }), [blocks]);

  if (!prefs.slash && query) setQuery("");
  useLayoutEffect(() => { if (!prefs.slash) slash.current = ""; }, [prefs.slash]);

  useEffect(() => {
    if (!active || (!query && !request && !confirmAI && !editing)) return;
    const outside = (e: PointerEvent) => {
      if (blocks.assistPending && e.target instanceof Element && e.target.closest(".term-agent-toggle:disabled")) return;
      if (!anchor.current?.contains(e.target as Node)) close(false);
    };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  });

  useLayoutEffect(() => {
    const controller: AssistController = {
      open,
      key(e) {
        if (!active || !available || e.type !== "keydown" || e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey) return false;
        if (e.key === "Escape" && (query || request || count || fix || offer || showService || natural || showAI || editing && draft?.undo != null)) {
          close(); return true;
        }
        if (request) return false;
        if (e.key === "ArrowRight" && !e.shiftKey && (complete || fix) && editing && matchesEcho(term, value)) {
          void accept(fix ?? complete); return true;
        }
        if (!confirmAI && count && (e.key === "ArrowDown" || e.key === "ArrowUp") && !e.shiftKey) {
          setSelected((index + count + (e.key === "ArrowDown" ? 1 : -1)) % count); return true;
        }
        if (query && e.key === "Backspace") { menu(query.slice(0, -1)); return true; }
        if (query && ((e.key === "Enter" && (selected >= 0 || list[index]?.[1] === query)) ||
          (e.key === " " && list[index]?.[1] === query))) {
          choose(index); return true;
        }
        if (e.key === "/" && prefs.slash && idle && !typed.current && !slash.current &&
          locked.current !== state?.epoch && term.buffer.active.baseY === term.buffer.active.viewportY) {
          menu("/"); return true;
        }
        return false;
      },
      data(data) {
        if (data.charCodeAt(0) === 27 && /^\[(?:[IO]|\d+;\d+R|[?>][\d;]*c)$/.test(data.slice(1))) return data;
        const current = blocks.state;
        if (request) close(false);
        if (slash.current) {
          const prefix = slash.current;
          if (active && blocks.normal && current?.activity === "ready") {
            if (/^[a-z]$/.test(data) && matchSlash(prefix + data).length) { menu(prefix + data); return ""; }
            if (data !== "\x03") data = prefix + data;
          }
          menu("");
        }
        const next = active && blocks.normal && (typed.current || locked.current !== current?.epoch) ?
          trackInput(typed.current, current, data) : undefined;
        if (!next) locked.current = current?.epoch;
        track(next);
        return data;
      },
    };
    return blocks.registerAssist(controller);
  });

  useLayoutEffect(() => {
    const el = anchor.current?.querySelector<HTMLElement>(".ta-item[aria-selected=true]");
    if (selected >= 0) el?.scrollIntoView({ block: "nearest" });
  }, [selected, anchor]);

  if (!available) return null;
  const ghost = complete?.command.slice(value.length);
  const action = fix ? "修正" : ghost ? "接受" : "";
  return <div ref={anchor} className="ta-anchor" style={{ fontFamily: term.options.fontFamily, fontSize: term.options.fontSize }}
    onMouseDown={e => {
      // Keep focus for terminal suggestions and buttons, but allow native text selection in the dialog.
      if (!request || (e.target instanceof Element && e.target.closest("button"))) e.preventDefault();
    }}>
    {query && <div className="ta-prefix">{query}<i/></div>}
    {ghost && <div className="ta-ghost">{ghost}</div>}
    {fix && <div className="ta-mark" style={{ width: "calc(var(--ta-cell) * " + fix.word.length + ")",
      left: "calc(var(--ta-x) - var(--ta-cell) * " + value.length + ")" }}/>}
    {action && <button className="ta-accept" onClick={() => void accept(fix ?? complete)}><kbd>→</kbd>{action}</button>}
    <div className="ta-panel" onWheel={event => event.stopPropagation()}>
      {request ? <TerminalCommandComposer blocks={blocks} request={request} agent={agent} topicId={topicId} close={close}
        fillDraft={fillDraft}/> :
      query ? <div className="ta-list" role="listbox" aria-label="斜杠指令">
        {list.map(([key, label, detail], n) => {
          const Icon = icons[key];
          return <button key={key} role="option" aria-selected={index === n} className={"ta-item " + (key === "ask" ? "ta-first" : "")}
            onClick={() => choose(n)}>
            {key === "ask" ? <AgentAvatar className="ta-face" avatar={agent?.avatar ?? ""} seed={agent?.id}/> : <Icon size={17}/>}
            <b>{key === "ask" ? "询问" + name : label}</b><span>{detail}</span>
            {key === "ask" ? <kbd>空格</kbd> : index === n && <CornerDownLeft size={14}/>}
          </button>;
        })}
        <KeyHelp slash name={name}/>
      </div> :
      editing && draft?.undo != null ? <div className="ta-hint"><Check size={15}/>已填入，回车执行
        <button onClick={() => void accept({ command: draft.undo! }, true)}><Undo2 size={14}/>撤销</button><button onClick={() => close()}><X size={14}/></button></div> :
      fix ? <div className="ta-card">
        <div className="ta-row"><SpellCheck2 className="ta-warn" size={18}/><strong>命令可能拼错了</strong><small>本地纠错</small>
          <button aria-label="忽略纠错" onClick={() => close()}><X size={15}/></button></div>
        <p>将 <code>{fix.word}</code> 改为 <code>{fix.fixed}</code>，保留原来的参数。</p>
        <div className="ta-diff"><del>{fix.word}</del><ArrowRight size={15}/><code><ins>{fix.fixed}</ins>{fix.rest}</code></div>
        <div className="ta-actions"><button className="ta-primary" onClick={() => void accept(fix)}>应用修正 <ArrowRight size={14}/></button>
          <button onClick={() => close()}>忽略</button><small>修正后手动回车</small></div>
      </div> :
      natural ? <div className="ta-hint"><Sparkles size={15}/>用自然语言生成命令？
        <button onClick={() => open({ mode: "cmd", initial: value, replace: draft })}>询问{name}</button><button onClick={() => close()}>忽略</button></div> :
      confirmAI ? <div className="ta-card"><strong>单次 AI 补全</strong><p>仅发送当前命令前缀，不更改自动补全设置。</p><code>{value}</code>
        <div className="ta-actions"><button className="ta-primary" onClick={() => { setConfirmAI(false); setOnce(true); term.focus(); }}>生成补全建议</button>
          <button onClick={() => close()}>取消</button></div></div> :
      editing && (options.length || candidates?.waiting || candidates?.message || showAI && value.length >= 3) ?
        <div className="ta-list ta-completions">
          <div className="ta-row">
            {options.length > 0 && <><History size={14}/>{options.some(x => x.suggestionId) ? "智能补全" : "当前主机历史"}</>}
            {prefs.ai && <small>AI 补全已开启</small>}
            {candidates?.waiting ? <LoaderCircle className="ta-spin" size={14}/> : once ?
              <button onClick={() => setOnce(false)}>仅看历史</button> : showAI &&
              <button onClick={() => setConfirmAI(true)}><Sparkles size={14}/>AI 补全一次</button>}
            {candidates?.message && <small>{candidates.message}</small>}
          </div>
          {options.map((item,n) => <button key={item.command} className="ta-item" aria-selected={index === n} onClick={() => choose(n)}>
            {item.suggestionId ? <Sparkles size={15}/> : <History size={15}/>}<code>{item.command}</code><small>{item.suggestionId ? name : "历史"}</small></button>)}
          {options.length > 0 && <KeyHelp/>}
        </div> :
      showService ? <DevServerCard key={service.commandId} info={service} blocks={blocks} dismiss={() => {
        setDismissed(service.commandId); term.focus();
      }} fillDraft={fillDraft} analyze={() => open({ mode: "analyze", commandId: service.commandId })}/> :
      offer ? <div className="ta-hint"><Sparkles size={16}/>{incident.category}
        <button onClick={() => open({ mode: "fix", commandId: incident.anchorId })}>分析错误</button>
        <button aria-label="忽略提示" onClick={() => close()}><X size={15}/></button></div> : null}
    </div>
  </div>;
}

function KeyHelp({ slash, name }: { slash?: boolean; name?: string }) {
  return <div className="ta-keys"><kbd>↑</kbd><kbd>↓</kbd>选择<kbd>{slash ? "↵" : "→"}</kbd>{slash ? "确认" : "接受"}
    <kbd>Esc</kbd>{slash ? "关闭" : "忽略"}{name && <small><Sparkles size={13}/>{name}</small>}</div>;
}
