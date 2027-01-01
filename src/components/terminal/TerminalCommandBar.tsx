import { shortcutLabel } from "../../shared/keyboardShortcuts";
import { ChevronDown, ChevronRight, FolderGit2, Monitor, Server } from "lucide-react";
import { useResources, show, more, openResource } from "../resources/actions";
import { registerTerminalTools, type ToolsPage } from "../../shared/terminalToolsSidebar";
import TerminalToolsSidebar from "./TerminalToolsSidebar";
import LocalFilesPanel from "./LocalFilesPanel";
import CommandHistoryPanel from "./CommandHistoryPanel";
import HostResources from "./HostResources";
import SshForwardPanel from "./SshForwardPanel";
import SftpPanel from "./SftpPanel";
import { useConfirm } from "../../hooks/useConfirm";
import { commandStatus as status, type TerminalBlocks } from "./terminalBlocks";
import { locateBlock } from "../../shared/terminalBlockNavigation";
import { useCallback, useLayoutEffect, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { ChartNoAxesCombined, Search, CircleCheck, FolderOpen, History, KeyRound, Hand, ScanText, Stethoscope, Ellipsis, X } from "lucide-react";
import { warning } from "@cherrystudio/ui";
import AgentAvatar from "../AgentAvatar";
import type { AgentConfig } from "../../shared/agent";
import { terminalAgentBusy, ensureBoundTopic } from "../../shared/hostWorkspace";
import { boundedSnapshot, type TerminalSnapshot } from "../../shared/terminalContext";
import { stageDiagnosis, type DiagnosisPreviewData } from "../../shared/terminalDiagnosis";
import DiagnosisPreview from "./DiagnosisPreview";
import TerminalBlockMenu from "./TerminalBlockMenu";
import "./TerminalCommandBar.css";

const api = window.electronAPI;
type Preview = DiagnosisPreviewData & { topicId: string; explain: boolean; resources: boolean };
type Source = { kind: "resources"; sampledAt: number } | { kind: "commands"; commandIds: string[] } | { kind: "command"; commandId: string } | { kind: "screen" | "selection"; text: string; truncated: boolean };

export default function TerminalCommandBar({ blocks, assistant, analysis, visible, screen, focusTerminal, previous, sessionLabel, onSearch }: {
  assistant?: AgentConfig;
  analysis: boolean;
  sessionLabel: string;
  onSearch: () => void;
  previous?: () => void;
  blocks: TerminalBlocks; visible: boolean; screen: () => TerminalSnapshot | undefined; focusTerminal: () => void;
}) {
  useSyncExternalStore(blocks.subscribe, blocks.snapshot);
  const { state, tabId, sessionId } = blocks;
  const selected = blocks.normal && blocks.selected;
  const [now, setNow] = useState(Date.now);
  const [initialFavorite, setInitialFavorite] = useState<string>();
  const [panel, setPanel] = useState<"resources" | "transfers">();
  const [tools, setTools] = useState<ToolsPage>();
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [query, setQuery] = useState("");
  const [localDir, setLocalDir] = useState<string>();
  const [hidden, setHidden] = useState(false);
  const lastPage = useRef<ToolsPage>("files");
  const sftp = useRef<{leave: () => Promise<boolean>}>(null);
  const ssh = sessionId.startsWith("ssh_");
  const { terminals, nav, projects, hosts } = useResources();
  const terminal = terminals.find(t => t.id === tabId);
  const originHost = terminal && hosts.find(h => h.id === terminal.hostId);
  const originProject = terminal && projects.find(p => p.id === terminal.projectId);
  const open = tools === "history";
  const [preview, setPreview] = useState<Preview>();
  const [chosen, setChosen] = useState(new Set<string>());
  const [multiple, setMultiple] = useState(false);
  function toggle(id: string) {
    const next = new Set(chosen);
    if (!next.delete(id)) {
      if (next.size >= 5) return warning("一次最多选择 5 条命令");
      next.add(id);
    }
    setChosen(next);
    setMultiple(true);
  }
  const busy = useRef(false);
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);
  const sessionBar = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const running = !!state?.current;
  const ticking = running && state?.activity === "running";
  useEffect(() => blocks.setVisible(visible), [blocks, visible]);

  useEffect(() => {
    if (!visible || !ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [visible, ticking]);

  useEffect(() => {
    if (!selected || !visible || panel || preview) return;
    const escape = (e: KeyboardEvent) => {
      if ((e.target as Element)?.closest?.(".terminal-tools")) return;
      if (!blocks.menu && !e.isComposing && e.key === "Escape" && !running && bar.current?.closest(".terminal-instance")?.contains(e.target as Node)) {
        e.preventDefault();
        e.stopPropagation();
        blocks.deselect();
      }
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [blocks, selected, visible, panel, preview, running]);

  const close = useCallback(() => {
    request.current++;
    setPanel(undefined);
    if (preview) {
      void api.invoke("terminal:diagnosis:prepare", { tabId, sessionId, topicId: preview.topicId, cancel: preview.evidenceId }).catch(() => {});
      setPreview(undefined);
    }
  }, [tabId, sessionId, preview]);

  useEffect(() => {
    if (!panel && !preview) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      close();
      focusTerminal();
    };
    const outside = (event: PointerEvent) => {
      const target = event.target as Element;
      if (panel === "transfers" && target.closest(".sf-progress")) return;
      if (!bar.current?.contains(target) && !sessionBar.current?.contains(target)) close();
    };
    window.addEventListener("keydown", escape);
    window.addEventListener("pointerdown", outside, true);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("pointerdown", outside, true);
    };
  }, [panel, preview, close, focusTerminal]);

  const leaving = useRef(false);
  async function changeTools(next?: ToolsPage, favorite?: string) {
    if (leaving.current || (next === "history" && blocks.state?.activity === "password")) return;
    if (next === "forward" && !ssh) return;
    if (tools === "files" && next !== "files" && sftp.current) {
      leaving.current = true;
      try {
        if (!await sftp.current.leave() || !bar.current) return;
      } finally { leaving.current = false; }
    }
    blocks.showMenu();
    close();
    setInitialFavorite(favorite);
    if (next) lastPage.current = next;
    if (next === "history") blocks.loadHistory();
    setTools(next);
    if (!next && visible) focusTerminal();
  }
  // Keep the title bar controller stable while command output and timers update.
  const openTools = useRef<(page: ToolsPage) => void>(() => {});
  const toggleTools = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    openTools.current = page => void changeTools(page);
    toggleTools.current = () => void changeTools(tools ? undefined :
      lastPage.current === "history" && state?.activity === "password" ? "files" : lastPage.current);
  });
  useLayoutEffect(() => registerTerminalTools(tabId, {
    open: !!tools, toggle: () => toggleTools.current(),
    show: page => openTools.current(page),
  }), [tabId, tools]);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setHost(bar.current?.closest<HTMLElement>(".terminal-instance") ?? null);
  }, []);
  if (state?.activity === "password" && open) setTools(undefined);

  async function run(task: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    try { await task(); }
    catch (err) { warning(err instanceof Error ? err.message : String(err)); }
    finally { busy.current = false; }
  }

  useEffect(() => {
    if (!visible || state?.activity === "password") {
      blocks.showMenu();
      close();
    } else if (blocks.menu) close();
  }, [visible, state?.activity, blocks, blocks.menu, close]);

  function togglePanel(next: typeof panel) {
    blocks.showMenu();
    close();
    if (next && next !== panel) {
      if (tools === "history" || tools === "forward") setTools(undefined);
      setPanel(next);
    }
    else if (next) focusTerminal();
  }

  async function attach(topicId: string, data: DiagnosisPreviewData, explain: boolean, resources: boolean) {
    try {
      await stageDiagnosis({ sessionId, tabId, topicId, label: data.label,
        question: explain ? "请解释这条命令、参数和可能的影响。" :
          resources ? "请分析当前主机的资源使用情况，判断是否存在性能瓶颈，并给出排查建议。" : undefined,
        diagnosis: { evidenceId: data.evidenceId, refs: data.refs } });
    } catch (err) {
      void api.invoke("terminal:diagnosis:prepare", { topicId, sessionId, tabId, cancel: data.evidenceId }).catch(() => {});
      throw err;
    }
  }

  function prepare(source: Source, review = false, explain = false) {
    if (open || tools === "forward") setTools(undefined);
    close();
    void run(async () => {
      const id = request.current;
      const { topicId } = await ensureBoundTopic(tabId);
      if (id !== request.current) return;
      const input = { sessionId, tabId, topicId };
      const data = await api.invoke("terminal:diagnosis:prepare", { ...input, source, preview: review,
        intent: explain ? "explain" : "analyze" });
      if (id !== request.current) {
        void api.invoke("terminal:diagnosis:prepare", { ...input, cancel: data.evidenceId }).catch(() => {});
        return;
      }
      const resources = source.kind === "resources";
      if (data.parts) setPreview({ topicId, ...data, explain, resources });
      else await attach(topicId, data, explain, resources);
    });
  }
  function capture(selection?: string, review = false) {
    const snapshot = selection == null ? screen() : boundedSnapshot("selection", selection);
    if (!snapshot) { warning("请选择包含报错的终端内容"); return; }
    prepare({ kind: selection == null ? "screen" : "selection", text: snapshot.text, truncated: snapshot.truncated }, review);
  }
  useEffect(() => {
    if (!visible) return;
    const ask = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail.tabId === tabId && detail.sessionId === sessionId) {
        blocks.assist?.open({ mode: "ask", selection: detail.text });
      }
    };
    window.addEventListener("terminal:ask", ask);
    return () => window.removeEventListener("terminal:ask", ask);
  }, [blocks, tabId, sessionId, visible]);
  const diagnose = useEffectEvent((event: Event) => {
    const detail = (event as CustomEvent).detail;
    if (detail.tabId === tabId) capture(detail.selection);
  });
  useEffect(() => {
    if (!visible) return;
    window.addEventListener("terminal:diagnose", diagnose);
    return () => window.removeEventListener("terminal:diagnose", diagnose);
  }, [visible]);

  const browsing = selected && !state?.current && state?.activity === "ready" ? selected : undefined;
  const row = state?.current ?? browsing ?? state?.latest;
  const link = browsing && blocks.get(browsing.commandId)?.link;
  const failed = row?.status === "exited" && !!row.exitCode && row.exitCode !== 130;
  const activity = state?.activity;
  const password = activity === "password";
  const agent = state?.current?.source === "agent" ? state.current : null;
  const { confirm, dialog } = useConfirm();
  const [reconnecting, setReconnecting] = useState(false);
  const recovery = useRef<AbortController | null>(null);
  const issue = state?.startupIssue;
  const canReconnect = visible && activity === "unknown" && (issue === "timeout" || issue === "missing");
  useEffect(() => () => recovery.current?.abort(), [canReconnect, sessionId, state?.epoch]);
  function reconnect() {
    void run(async () => {
      const controller = new AbortController();
      recovery.current = controller;
      setReconnecting(true);
      try {
        const accepted = await confirm({
          signal: controller.signal, title: "重新连接 SSH", okText: "重新连接",
          content: "将结束当前 SSH 会话并打开新 Shell。端口转发将停止，未提交的远端输入无法恢复。",
        });
        if (!accepted || controller.signal.aborted || !bar.current?.getClientRects().length) return;
        await api.invoke("ssh:kill", { intent: "reconnect", tabId, sessionId, epoch: state?.epoch ?? 0 });
      } finally {
        recovery.current = null;
        setReconnecting(false);
      }
    });
  }
  const hint = activity && {
    recognizing: "正在识别子 Shell", nested: "子 Shell · 仅可手动操作", password: "等待输入密码或验证码", interactive: "交互程序中", editing: "正在输入",
    recovering: row?.status === "timed-out" ? "命令超时 · 等待 Shell 恢复" : "等待 Shell 恢复", closed: "已断开", ready: state?.inChild && row?.status === "unknown" ? "子 Shell · 命令识别已启用" : "", running: row?.status === "running" ? "" : "执行中",
    unknown: issue ? {
      initializing: "正在初始化 Shell", plain: "未启用命令识别 · 可手动操作",
      timeout: "Shell 探测超时", missing: "未收到 Shell 就绪标记",
    }[issue] : row ? "" : "未确认提示符 · 仅可手动操作",
  }[activity];
  const incident = state?.incident;
  const related = incident?.commandIds ?? [];
  const suggest = analysis && visible && !panel && !preview && !blocks.menu && !browsing &&
    activity === "ready" && !state?.current && !!incident?.id && !incident.muted && incident.anchorId === row?.commandId;
  const act = (action: string) => void run(async () => {
    await api.invoke("terminal:command:incident", { tabId, sessionId, id: incident?.id, action });
  });
  const legacyFailure = analysis && failed && !row.trustedEnd && row.source === "user" && !hint && !browsing && !suggest;
  const title = "将本条命令和输出加入排障草稿";
  return <>
  <div className="terminal-command-bar terminal-session-bar" ref={sessionBar}>
    <span className="tc-session" title={sessionLabel}>{terminal?.name || sessionLabel}</span>
    <small>{ssh ? "SSH" : state?.detectedShell || "Shell"}</small>
    <i className="tc-space"/>
    {ssh && <HostResources sessionId={sessionId} tabId={tabId}
      visible={visible} disabled={!!agent || password} compact={!!agent || password || !!selected || suggest || canReconnect}
      open={panel === "resources"} toggle={() => togglePanel("resources")}
      analyze={sampledAt => prepare({ kind: "resources", sampledAt })}/>}
    <button title={"搜索终端 " + shortcutLabel("⌘F", "Ctrl+Shift+F")} aria-label="搜索终端" onClick={onSearch}><Search size={16}/></button>
    {ssh ? <SftpPanel ref={sftp} slot={slot} open={tools === "files"} show={value => void changeTools(value ? "files" : undefined)}
      tabId={tabId} sessionId={sessionId} visible={visible} directoryRevision={state?.directoryRevision ?? 0}
      expanded={panel === "transfers"} expand={value => togglePanel(value ? "transfers" : undefined)}
      obscured={!!preview || !!blocks.menu || (!!panel && panel !== "transfers")}/>
      : <button title="本机文件" aria-label="本机文件" aria-expanded={tools === "files"}
          onClick={() => void changeTools(tools === "files" ? undefined : "files")}><FolderOpen size={15}/></button>}
    <button className="tc-history-toggle" disabled={password} aria-label="最近命令与排障选项" title={"命令历史与收藏 " + shortcutLabel("⌘⇧H")} aria-expanded={open}
      onClick={() => void changeTools(open ? undefined : "history")}><History size={14}/></button>
    {terminal && <button title="终端菜单" onClick={e => more(e,terminal)}><Ellipsis size={16} /></button>}
    {ssh && <SshForwardPanel tabId={tabId} sessionId={sessionId} visible={visible} slot={slot}
      open={tools === "forward"} show={value => void changeTools(value ? "forward" : undefined)} />}
  </div>
  {originHost && <div className="term-origin">
    <button title={originHost.meta} onClick={() => openResource(originHost)}>
      {ssh ? <Server size={13} /> : <Monitor size={13} />}<span>{originHost.name}</span>
    </button>
    {originProject && <><ChevronRight size={12} /><button title={originProject.path} onClick={() => openResource(originProject)}>
      <FolderGit2 size={14} /><span>{originProject.name}</span></button></>}
  </div>}
  <div className="terminal-command-bar" ref={bar}>
    {dialog}
    {password && <KeyRound className="tc-failure" size={14} aria-hidden/>}
    {!password && row?.status === "exited" && row.exitCode === 0 && <CircleCheck size={14} color="#79ddbb"/>}
    <span aria-live={password ? "polite" : "off"} className={password || (failed && !hint) ? "tc-failure" : ""}
      title={activity === "editing" ? "请先完成输入，或按 Ctrl+C 清空当前行" : hint || (row && status(row, now))}>
      {hint || (suggest && incident?.category && (incident.category !== "命令失败" || incident.count > 1)
        ? incident.category + ((incident.count ?? 0) > 1 ? " ×" + incident.count : "") : null) || (row ? `${row.source === "agent" ? "Pi" : "Shell"} · ${status(row, now)}` :
        state?.integrated ? `${state.detectedShell ?? "Shell"} · 命令识别已启用` : "可选中输出排查")}
    </span>
    {canReconnect && <button className="tc-cta" disabled={reconnecting} onClick={reconnect}>重新连接</button>}
    {password && <button className="tc-cta" title="直接在终端输入，Pi 将等待输入完成" onClick={focusTerminal}>前往终端输入</button>}
    {agent && <button title="停止本轮 Pi 操作，保留前台程序。按 Ctrl+C 可中断程序" onClick={() => void run(async () => {
      await api.invoke("terminal:command:takeover", { tabId, sessionId, commandId: agent.commandId });
      focusTerminal();
    })}><Hand size={14}/>接管</button>}
    {browsing && <>
      {link && <button onClick={() => locateBlock(link, "chat")}>查看对话</button>}
      {blocks.hasEvidence(browsing.commandId) && <button title={title}
        onClick={() => prepare({ kind: "command", commandId: browsing.commandId })}>排障</button>}
    </>}
    {selected && !password && !agent && <button className="tc-cta" onClick={() => blocks.deselect(true)}>返回最新</button>}
    {legacyFailure && <button className="tc-cta" title="未确认 Shell 结束标记，仅供手动分析"
      onClick={() => prepare({ kind: "command", commandId: row.commandId })}>排障</button>}
    {suggest && <>
      <button className="tc-cta" title={title} onClick={() => related.length > 1
          ? prepare({ kind: "commands", commandIds: related }, true)
          : prepare({ kind: "command", commandId: related[0] ?? row!.commandId }, !!incident && incident.category !== "命令失败")}>
        <Stethoscope size={14}/>{related.length > 1 ? "排障 · " + related.length + " 条" : "排障"}
      </button>
      <button aria-label="收起提示" title="忽略本次" onClick={() => act("dismiss")}><X size={12}/></button>
    </>}
    {!password && !agent && !state?.integrated && <button title="将当前屏幕加入排障草稿" aria-label="排查当前屏幕" onClick={() => capture()}>
      <ScanText size={14}/>{!selected && !suggest && !agent && "排查屏幕"}
    </button>}
    {!password && !agent && row && !running && blocks.hasEvidence(row.commandId) &&
      <button title="分析执行结果" onClick={() => { close(); blocks.assist?.open({ mode: "analyze", commandId: row.commandId }); }}>
        <ChartNoAxesCombined size={14}/>分析结果</button>}
    {!password && !agent && <button className="tc-compose-toggle" aria-label="生成命令" title={"询问智能体或生成命令 " + shortcutLabel("⌘I", "Ctrl+Shift+I")}
      onClick={() => { close(); blocks.assist?.open({ mode: "ask" }); }}><AgentAvatar tile className="tc-agent-avatar" avatar={assistant?.avatar ?? ""} seed={assistant?.id}/><b>{assistant?.name || "智能体"}</b><kbd>{shortcutLabel("⌘ I", "Ctrl+Shift+I")}</kbd></button>}
    {!password && !agent && <button className="term-agent-toggle" title="切换智能体" aria-label="切换智能体" aria-haspopup="menu"
      disabled={blocks.assistPending || !!preview || terminalAgentBusy(nav.chat,tabId)} onClick={e => {
      const rect = e.currentTarget.getBoundingClientRect();
      show("termAgents", terminal ?? { kind:"terminal", id:tabId, sessionId, hostId:"", name:sessionLabel, meta:"" },
        { agentId:assistant?.id, x:rect.right-310, y:rect.top });
    }}><ChevronDown size={14}/></button>}
    {tools && host && <TerminalToolsSidebar host={host} page={tools} ssh={ssh} change={changeTools} slot={setSlot}>
      {tools === "files" && !ssh && <LocalFilesPanel tabId={tabId} sessionId={sessionId} visible={visible}
        directoryRevision={state?.directoryRevision ?? 0} dir={localDir} browse={setLocalDir} hidden={hidden} hide={setHidden}/>}
      {open && visible && !password && <div className="tc-popover tc-history">
      {!multiple ? <CommandHistoryPanel blocks={blocks} query={query} setQuery={setQuery} close={() => void changeTools()} focusTerminal={focusTerminal}
        preview={commandId => prepare({ kind: "command", commandId }, true)}
        explain={commandId => prepare({ kind: "command", commandId }, false, true)}
        investigate={commandId => { setChosen(new Set([commandId])); setMultiple(true); }}
        initialFavorite={initialFavorite} multi={() => { setInitialFavorite(undefined); setMultiple(true); setChosen(new Set()); }}>
        {previous && <button onClick={() => { void changeTools(); previous(); }}>上次连接</button>}
        <button aria-label={state?.integrated ? "排查当前屏幕" : undefined} onClick={() => capture(undefined, true)}>预览屏幕并排查</button>
        {incident && <button onClick={() => act(incident.muted ? "unmute" : "mute")}>
          {incident.muted ? "恢复错误提示" : "本会话静音"}</button>}
        {sessionId.startsWith("ssh_") && <p>{state?.integrated
          ? `${state.detectedShell ?? "Shell"} 命令识别已启用，断开后自动失效。`
          : "未收到命令标记，可选中输出或使用屏幕排障。"}</p>}
      </CommandHistoryPanel> : <>

      <div className="tc-row"><span>最近命令{chosen.size ? " · 已选 " + chosen.size + "/5" : ""}</span>
        <button onClick={() => { setMultiple(false); setChosen(new Set()); }}>取消多选</button>
      </div>
      {[...chosen].filter(id => !blocks.hasEvidence(id)).map(id =>
        <button key={id} className="tc-failure" onClick={() => toggle(id)}>已过期 · 点击移除</button>)}
      {!blocks.history.length && <p>暂无命令记录。可选中报错或排查当前屏幕。</p>}
      {blocks.history.map((item) => {
        const block = blocks.get(item.commandId);
        return <div key={item.commandId} className="tc-row" data-command-id={item.commandId}>
        <input type="checkbox" aria-label="选择命令" checked={chosen.has(item.commandId)} onChange={() => toggle(item.commandId)}/>
        <button className="tc-history-item" title="选择命令" onClick={() => toggle(item.commandId)}>
          <span>{item.source === "agent" && "Pi · "}{new Date(item.startedAt).toLocaleTimeString()} · {item.label || "命令"}{item.commandCompleteness === "first" && "（首段）"}</span>
          {status(item, now)}
        </button>
        {block && blocks.normal && <button onClick={() => { close(); blocks.reveal(item.commandId); }}>
          {block.outputOnly ? "定位输出" : "定位"}
        </button>}
        {block?.link && <button title="查看对话" onClick={() => { close(); locateBlock(block.link!, "chat"); }}>对话</button>}
        <button aria-label="命令操作" onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          close(); blocks.showMenu(item.commandId, rect.left, rect.bottom, "multi");
        }}><Ellipsis size={14}/></button>
      </div>;
      })}
      <div className="tc-row tc-actions">
        <button onClick={() => setChosen(new Set())}>清空</button>
        <button className="tc-cta" disabled={!chosen.size || [...chosen].some(id => !blocks.hasEvidence(id))}
          onClick={() => prepare({ kind: "commands", commandIds: [...chosen] }, true)}>预览并排障</button>
      </div>
      </>}
    </div>}
    </TerminalToolsSidebar>}
    {visible && blocks.menu && blocks.normal && !password && <TerminalBlockMenu blocks={blocks}
      favorite={id => { close(); setMultiple(false); setChosen(new Set()); void changeTools("history", id); }}
      key={blocks.menu.commandId} chosen={chosen.has(blocks.menu.commandId)} focusTerminal={focusTerminal}
      toggle={id => { toggle(id); void changeTools("history"); }}
      prepare={(commandId, explain) => prepare({ kind: "command", commandId }, false, explain)} />}
    {visible && preview && !panel && !password && <DiagnosisPreview data={preview} tabId={tabId} topicId={preview.topicId} close={close} confirm={(selections, reference) => void run(async () => {
      const { topicId, evidenceId } = preview;
      const data = await api.invoke("terminal:diagnosis:stage", { sessionId, tabId, topicId, evidenceId, selections, reference });
      await attach(topicId, data, preview.explain, preview.resources);
      close();
      if (preview.parts && preview.parts.length > 1) { setChosen(new Set()); setMultiple(false); }
    })}/>}
  </div>
  </>;
}
