import { useEffect, useRef, useState } from "react";
import { ArrowRight, Plus, Search, X } from "lucide-react";
import { warning } from "@cherrystudio/ui";
import { getSettingsSnapshot, useSettings } from "../../shared/settingsStore";
import { getChatAgents } from "../../shared/settings";
import { getWorkspaceNav, selectChatTopic } from "../../shared/workspaceNav";
import { getWorkspaceTabs, workspaceTabGroups } from "../../shared/workspaceTabs";
import { getTerminalSessionId, waitForTerminalSession } from "../../shared/terminalSessionRegistry";
import {
  boundTerminalHostInfo,
  boundTerminalLabel,
  connectHostWorkspace,
  formatBoundTerminalHost,
  openBoundHostSession,
  waitForChatTopic,
  type HostConnectTarget,
} from "../../shared/hostWorkspace";
import { referenceSnapshot, type MessageSource } from "../../shared/referenceContent";
import type { CommandState } from "../../shared/terminalDiagnosis";
import { createTopicForAgent } from "../../shared/createTopicForAgent";
import {
  assertReferenceTarget,
  checkReferenceTerminal,
  referenceChannel,
  type ReferenceRequest,
  type ReferenceTarget,
  type ReferenceContent,
} from "../../shared/conversationReference";
import TerminalHostPicker from "../terminal/TerminalHostPicker";
import "./ConversationReference.css";

type Choice = ReferenceTarget & { title: string; detail: string };
type Picker = ReferenceContent & {
  destination: ReferenceRequest["destination"];
  agentId?: string;
  targets: Choice[];
};

function choices(terminal: boolean) {
  const { chat, terminal: rail } = getWorkspaceNav();
  const agents = getChatAgents(getSettingsSnapshot());
  const groups = terminal ? workspaceTabGroups() : [];
  const items: Choice[] = [];
  const topics = [...chat.topics].sort((a, b) => b.updatedAt - a.updatedAt);
  for (const topic of topics) {
    const tabId = topic.terminalTabId;
    if (!!tabId !== terminal) continue;
    const agent = agents.find((a) => a.id === topic.agentId);
    if (!agent) continue;
    const host = formatBoundTerminalHost(boundTerminalHostInfo(tabId, rail.groups));
    if (terminal && !host) continue;
    const sessionId = getTerminalSessionId(tabId);
    const index = groups.findIndex((group) => group.tabs.some((t) => t.id === "terminal:" + tabId));
    items.push({
      topicId: topic.id,
      agentId: agent.id,
      tabId,
      sessionId,
      title: topic.name || host || "新对话",
      detail: [agent.name, host, index >= 0 && "标签 " + (index + 1), terminal && !sessionId && "未连接"]
        .filter(Boolean)
        .join(" · "),
    });
  }
  return items;
}

async function readyTarget(topicId: string, agentId: string, tabId: string): Promise<ReferenceTarget> {
  const sessionId = await waitForTerminalSession(tabId);
  const target = { topicId, agentId, tabId, sessionId };
  for (let i = 0; i < 60; i++) {
    assertReferenceTarget(target);
    const state = (await window.electronAPI.invoke("terminal:command:state", {
      tabId,
      sessionId,
    })) as CommandState;
    if (state.activity === "ready" && !state.current) return target;
    if (
      state.activity &&
      !["unknown", "recovering"].includes(state.activity) &&
      state.startupIssue !== "initializing"
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("终端尚未就绪，请回到原对话重新引用");
}

async function deliverExisting(target: ReferenceTarget, content: ReferenceContent, returnTo?: MessageSource) {
  const { topicId, agentId, tabId, sessionId } = target;
  const nav = getWorkspaceNav().chat;
  const topic = nav.topics.find((t) => t.id === topicId);
  if (
    !topic ||
    topic.agentId !== agentId ||
    topic.terminalTabId !== tabId ||
    !getChatAgents(getSettingsSnapshot()).some((a) => a.id === agentId)
  ) {
    throw Error("目标对话或智能体已变化，请重新选择");
  }
  if (nav.loadingTopicIds.includes(topicId) || nav.awaitingTopicIds.includes(topicId))
    throw Error("目标对话正在处理任务");
  if (tabId) {
    const origin = getWorkspaceTabs().activeTabId;
    await checkReferenceTerminal(target);
    if (getWorkspaceTabs().activeTabId !== origin) return;
    await openBoundHostSession(tabId, "left", topicId);
  } else selectChatTopic(topicId);
  await referenceChannel.stage({ topicId, agentId, tabId, sessionId, ...content, returnTo });
}

export default function ReferenceTargetPicker() {
  const [picker, setPicker] = useState<Picker>();
  const [query, setQuery] = useState("");
  const [connect, setConnect] = useState(false);
  const settings = useSettings();
  const busy = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const open = async (event: Event) => {
      if (busy.current) return;
      const request = (event as CustomEvent<ReferenceRequest>).detail;
      const { title, text, tabId, sessionId, commandId } = request;
      if (tabId && (!sessionId || getTerminalSessionId(tabId) !== sessionId)) return warning("原终端已断开");
      const origin = getWorkspaceTabs().activeTabId;
      busy.current = true;
      try {
        const nav = getWorkspaceNav();
        const host = request.host ?? boundTerminalLabel(tabId, nav.terminal.groups);
        const bound = tabId ? nav.chat.topics.filter((t) => t.terminalTabId === tabId) : [];
        const topicId =
          bound.find((t) => t.id === nav.chat.activeTopicId)?.id ??
          (bound.length === 1 ? bound[0].id : undefined);
        const content = await window.electronAPI.invoke("chat:reference:prepare", {
          title,
          host: host ?? undefined,
          verification: request.verification,
          text,
          tabId,
          sessionId,
          commandId,
        });
        if (origin !== getWorkspaceTabs().activeTabId) return;
        content.source =
          request.source ??
          (tabId && sessionId && commandId
            ? { kind: "command", tabId, sessionId, commandId, topicId }
            : { kind: "selection" });
        const original = request.returnTo;
        if (original) {
          if (original.surface !== "desktop" || request.source?.surface !== "terminal")
            throw Error("无法确认原对话");
          await deliverExisting({ topicId: original.topicId, agentId: original.agentId }, content, original);
          return;
        }
        setQuery("");
        setConnect(false);
        setPicker({
          ...content,
          destination: request.destination,
          agentId: request.agentId,
          targets: choices(request.destination === "terminal"),
        });
      } catch (e) {
        warning((e as Error).message);
      } finally {
        busy.current = false;
      }
    };
    window.addEventListener("chat:reference", open);
    return () => window.removeEventListener("chat:reference", open);
  }, []);
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    el.showModal();
    el.querySelector("input")?.focus();
    return () => el.close();
  }, [picker, connect]);
  if (!picker) return null;
  const terminal = picker.destination === "terminal";
  const close = () => setPicker(undefined);
  async function deliver(agentId: string, existing?: Choice, host?: HostConnectTarget) {
    if (busy.current) return;
    busy.current = true;
    const content = referenceSnapshot(picker);
    close();
    try {
      const agent = getChatAgents(getSettingsSnapshot()).find((a) => a.id === agentId);
      if (!agent) throw Error("智能体已删除，请重新选择");
      let target: ReferenceTarget;
      if (existing) {
        await deliverExisting(existing, content);
        return;
      }
      if (host) {
        const { tabId, topicId } = await connectHostWorkspace(host, { agentId });
        target = await readyTarget(topicId, agentId, tabId);
      } else {
        const topic = await createTopicForAgent(agent);
        if (!topic) throw Error("创建对话失败");
        await waitForChatTopic(topic.id);
        selectChatTopic(topic.id);
        target = { topicId: topic.id, agentId };
      }
      await referenceChannel.stage({ ...target, ...content });
    } catch (e) {
      warning((e as Error).message);
    } finally {
      busy.current = false;
    }
  }
  if (connect) {
    return (
      <div className="ref-connect">
        <TerminalHostPicker
          mode="connect"
          defaultAgentId={picker.agentId}
          sshHosts={settings.sshHosts}
          style={{ position: "relative" }}
          onClose={close}
          onPickLocal={(id) => void deliver(id, undefined, { kind: "local" })}
          onPickHost={(hostId, id) => void deliver(id, undefined, { kind: "host", hostId })}
          onQuickConnect={(host, id) => void deliver(id, undefined, { kind: "quick", host })}
          onNewConversation={() => {}}
          onNewLocalConversation={() => {}}
        />
      </div>
    );
  }
  const match = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase());
  const targets = picker.targets.filter((t) => match(t.title + " " + t.detail));
  const agents = getChatAgents(settings).filter((a) => match(a.name));
  return (
    <dialog
      className="ref-picker"
      ref={dialog}
      aria-label={terminal ? "在终端继续" : "引用到智能体"}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div>
        <header>
          <strong>{terminal ? "在终端继续" : "引用到智能体"}</strong>
          <button aria-label="取消选择" onClick={close}>
            <X size={16} />
          </button>
        </header>
        <label>
          <Search size={15} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={terminal ? "搜索终端或主机" : "搜索智能体或对话"}
          />
        </label>
        <section>
          {!terminal && agents.length > 0 && (
            <>
              <h4>新建对话</h4>
              {agents.map((a) => (
                <button key={a.id} data-agent={a.id} onClick={() => void deliver(a.id)}>
                  <Plus size={14} />
                  <span>{a.name}</span>
                </button>
              ))}
            </>
          )}
          {targets.length > 0 && <h4>{terminal ? "已有终端" : "最近对话"}</h4>}
          {targets.slice(0, terminal ? undefined : 10).map((t) => (
            <button
              key={t.topicId}
              data-topic={t.topicId}
              disabled={terminal && !t.sessionId}
              onClick={() => void deliver(t.agentId, t)}
            >
              <span>
                {t.title}
                <small>{t.detail}</small>
              </span>
              <ArrowRight size={14} />
            </button>
          ))}
          {!targets.length && (terminal || !agents.length) && (
            <p>{query ? "无匹配结果" : "没有可用的终端"}</p>
          )}
          {terminal && (
            <button className="ref-new" onClick={() => setConnect(true)}>
              <Plus size={15} />
              连接主机…
            </button>
          )}
        </section>
        <footer>只加入草稿，确认后再发送</footer>
      </div>
    </dialog>
  );
}
