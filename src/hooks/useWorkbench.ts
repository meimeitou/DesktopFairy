import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { warning } from "@cherrystudio/ui";
import type { BrowserState } from "../shared/browser";
import { connectHostWorkspace, openBoundHostSession, requestOpenTerminalSession, waitForChatTopic, type HostConnectTarget } from "../shared/hostWorkspace";
import { createTopicForAgent } from "../shared/createTopicForAgent";
import { getSettingsSnapshot, setSettings, useSettings } from "../shared/settingsStore";
import { getDefaultAssistant } from "../shared/settings";
import { getWorkspaceNav, patchWorkspaceNav, selectChatTopic, showBrowserSurface, showWorkspaceSurface, type WorkspaceNavState } from "../shared/workspaceNav";
import { bindWorkspaceSplit, getWorkspaceTabs, openPiPlugins, openWorkspaceTab, type WorkspaceTabGroup, type WorkspaceTabsState } from "../shared/workspaceTabs";
import { getTerminalSessionId } from "../shared/terminalSessionRegistry";
import { defaultWorkbench, listRecent, readHistory, rememberVisit, tabRecent, writeHistory, type Recent, type WorkbenchMessage } from "../shared/workbench";

type Modal = "search" | "all" | "hosts" | "preferences" | "reconnect" | null;
type Notice = { text: string; action?: string; apply?: () => void };
type ClosedGroup = Recent[];

async function openWeb(url?: string) {
  const result = await window.electronAPI.invoke("browser:ui", { action: "open", url }) as BrowserState & { ok: boolean; error?: string };
  if (!result.ok || !result.activeTabId) throw new Error(result.error || "打开网页失败");
  showBrowserSurface();
  openWorkspaceTab("browser", result.activeTabId);
  return "browser:" + result.activeTabId;
}

async function openTerminal(target: HostConnectTarget) {
  const { tabId } = await requestOpenTerminalSession(target);
  showWorkspaceSurface("terminal");
  openWorkspaceTab("terminal", tabId);
  return "terminal:" + tabId;
}

async function reopen(item: Recent) {
  const nav = getWorkspaceNav();
  if (item.topicId) {
    if (!nav.chat.topics.some(t => t.id === item.topicId)) throw new Error("该对话已删除");
    if (item.tabId) {
      if (!await openBoundHostSession(item.tabId, "left", item.topicId, true)) return;
    } else selectChatTopic(item.topicId);
    return "chat:" + item.topicId;
  }
  if (item.kind === "web") return openWeb(item.url);
  if (item.kind === "pi") { openPiPlugins(); return "pi:plugins"; }
  if (item.tabId && getTerminalSessionId(item.tabId)) {
    openWorkspaceTab("terminal", item.tabId);
    return "terminal:" + item.tabId;
  }
  if (item.kind === "term") return openTerminal({ kind: "local" });
  if (!item.hostId) throw new Error("请重新选择主机");
  return openTerminal({ kind: "host", hostId: item.hostId });
}

export function useWorkbench(nav: WorkspaceNavState, tabs: WorkspaceTabsState, browser: BrowserState) {
  const settings = useSettings();
  const prefs = { ...defaultWorkbench, ...settings.workbench };
  const [selected, setSelected] = useState("");
  const agent = settings.agents.find(a => a.id === selected) ?? getDefaultAssistant(settings);
  const [history, setHistory] = useState(readHistory);
  const [createOpen, setCreateOpen] = useState(false);
  const [modal, setModal] = useState<Modal>(null);
  const [notice, notify] = useState<Notice | null>(null);
  const [reconnect, setReconnect] = useState<ClosedGroup>([]);
  const [message, setMessage] = useState<WorkbenchMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const closed = useRef<ClosedGroup[]>([]);
  const lastVisit = useRef("");
  const opening = useRef(false);
  const searchable = useMemo(() => listRecent({ ...history, hidden: [] }, nav.chat.topics, settings), [history, nav.chat.topics, settings]);
  const recent = useMemo(() => searchable.filter(item => !history.hidden.includes(item.key)), [history.hidden, searchable]);

  useEffect(() => { writeHistory(history); }, [history]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => notify(null), notice.action ? 6200 : 2600);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const tab = tabs.tabs.find(t => t.id === tabs.activeTabId);
    if (!tab || tabs.closed) { lastVisit.current = ""; return; }
    const item = tabRecent(tab, nav, browser, settings, tabs.splits);
    if (!item) return;
    const identity = [tab.id, item.key, item.title].join("\n");
    if (identity === lastVisit.current) return;
    lastVisit.current = identity;
    setHistory(previous => rememberVisit(previous, item));
  }, [browser, nav, settings, tabs]);

  const run = useCallback(async (task: () => Promise<unknown>) => {
    if (opening.current) return false;
    opening.current = true;
    setBusy(true);
    setModal(null);
    notify(null);
    try { await task(); return true; }
    catch (e) { warning(e instanceof Error ? e.message : String(e)); return false; }
    finally { opening.current = false; setBusy(false); }
  }, []);

  const openGroup = useCallback((items: ClosedGroup, confirmed = false) => {
    if (!confirmed && items.some(i => i.kind === "ssh" && !getTerminalSessionId(i.tabId))) {
      setReconnect(items);
      setModal("reconnect");
      return;
    }
    void run(async () => {
      const ids: string[] = [];
      for (const item of items) {
        const id = await reopen(item);
        if (!id) return;
        ids.push(id);
      }
      if (ids.length === 2 && ids[0] !== ids[1]) bindWorkspaceSplit(ids[0], ids[1]);
      const pos = closed.current.indexOf(items);
      if (pos !== -1) closed.current.splice(pos, 1);
    });
  }, [run]);

  const restore = useCallback(() => {
    if (opening.current) return;
    const { chat } = getWorkspaceNav();
    const { sshHosts } = getSettingsSnapshot();
    while (closed.current.length) {
      const items = closed.current.at(-1)!;
      const available = items.filter(item => {
        if (item.topicId) return chat.topics.some(topic => topic.id === item.topicId);
        return !item.hostId || sshHosts.some(host => host.id === item.hostId);
      });
      if (available.length) {
        closed.current[closed.current.length - 1] = available;
        openGroup(available);
        return;
      }
      closed.current.pop();
    }
    notify({ text: "没有最近关闭的标签页" });
  }, [openGroup]);

  useEffect(() => {
    const remember = (event: Event) => {
      const groups = (event as CustomEvent<WorkspaceTabGroup[]>).detail;
      for (const group of groups) {
        const entries = group.tabs.map(t => tabRecent(t, getWorkspaceNav(), browser, getSettingsSnapshot(), getWorkspaceTabs().splits))
          .filter((i): i is Recent => !!i);
        // When branches share one terminal, restore the chat in this pair.
        const paired = entries.find(item => item.topicId && item.tabId && group.tabs.some(tab => tab.id === "chat:" + item.topicId));
        const unique = paired && entries.every(item => item.tabId === paired.tabId) ? [paired] : entries;
        if (!unique.length) continue;
        closed.current = [...closed.current.slice(-19), unique];
        if (group === groups.at(-1)) notify({
          text: groups.length > 1 ? "已关闭 " + groups.length + " 个标签页" : "已关闭「" + unique.map(i => i.title).join(" / ") + "」", action: "重新打开", apply: restore,
        });
      }
    };
    window.addEventListener("workspace:closed", remember);
    return () => window.removeEventListener("workspace:closed", remember);
  }, [browser, restore]);

  function start(input: Omit<WorkbenchMessage, "topicId" | "tabId">, target?: HostConnectTarget, agentId = agent?.id) {
    return run(async () => {
      const chosen = getSettingsSnapshot().agents.find(a => a.id === agentId);
      if (!chosen) throw new Error("请选择智能体");
      let topicId: string;
      let tabId: string | undefined;
      if (target) {
        ({ topicId, tabId } = await connectHostWorkspace(target, { agentId: chosen.id }));
      } else {
        const topic = await createTopicForAgent(chosen);
        if (!topic) throw new Error("创建对话失败");
        topicId = topic.id;
        await waitForChatTopic(topicId);
        selectChatTopic(topicId);
      }
      if (input.text || input.attachments.length) setMessage({ ...input, topicId, tabId });
    });
  }

  function updateRecent(item: Recent, remove: boolean) {
    const key = item.key;
    const toggle = (list: string[]) => list.includes(key) ? list.filter(id => id !== key) : [key, ...list];
    setHistory(h => remove
      ? { ...h, hidden: [key, ...h.hidden.filter(id => id !== key)] }
      : { ...h, pinned: toggle(h.pinned), hidden: h.hidden.filter(id => id !== key) });
    if (remove) notify({ text: "已从最近使用中移除", action: "撤销", apply: () =>
      setHistory(h => ({ ...h, hidden: h.hidden.filter(id => id !== key) })) });
  }

  function togglePet() {
    const visible = !prefs.pet;
    setSettings(s => ({ ...s, workbench: { ...defaultWorkbench, ...s.workbench, pet: visible } }));
    notify(visible ? null : {
      text: "已隐藏工作台桌宠", action: "恢复",
      apply: () => setSettings(s => ({ ...s, workbench: { ...defaultWorkbench, ...s.workbench, pet: true } })),
    });
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || nav.settingsOpen || modal) return;
      if (event.key === "Escape" && !createOpen) { notify(null); return; }
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key === "b" && !getWorkspaceTabs().activeTabId) {
        event.preventDefault();
        patchWorkspaceNav({ railCollapsed: !getWorkspaceNav().railCollapsed });
      }
      if (key !== "t") return;
      if (event.shiftKey) {
        event.preventDefault();
        restore();
      } else if (!getWorkspaceTabs().activeTabId) {
        event.preventDefault();
        setCreateOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nav.settingsOpen, modal, createOpen, restore]);

  return {
    settings, prefs, agent, setSelected, modal, setModal, createOpen, setCreateOpen, notice, notify, reconnect, message, setMessage,
    busy, recent, searchable, start, restore, togglePet, updateRecent, openGroup,
    web: (url?: string) => run(() => openWeb(url)),
    terminal: () => run(() => openTerminal({ kind: "local" })),
  };
}

export type WorkbenchController = ReturnType<typeof useWorkbench>;
