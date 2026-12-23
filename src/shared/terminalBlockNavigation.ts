import { createContext } from "react";
import { warning } from "@cherrystudio/ui";
import { getTerminalSessionId } from "./terminalSessionRegistry";
import { getWorkspaceNav } from "./workspaceNav";
import { activateWorkspaceTab, getWorkspaceTabs, openWorkspaceTab } from "./workspaceTabs";
import type { MessageSource } from "./referenceContent";
import type { CommandRef, ToolRef } from "./terminalDiagnosis";

export const TerminalTopicContext = createContext<{ id: string; name?: string; terminalTabId?: string; agentId?: string } | null>(null);

export interface BlockLink {
  tool: ToolRef;
  tabId: string;
  sessionId: string;
  commandId: string;
  outputOnly: boolean;
  reveal: () => boolean;
}
type ChatTarget = (link: BlockLink | MessageSource) => "done" | "pending" | "missing";
const chats = new Map<string, Set<ChatTarget>>();
const links = new Map<string, Set<BlockLink>>();
const listeners = new Set<() => void>();
const key = (tool: ToolRef) => JSON.stringify([tool.topicId, tool.requestId, tool.toolCallId]);

export function subscribeBlockLinks(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function registerBlock(link: BlockLink) {
  const id = key(link.tool);
  const group = links.get(id) ?? new Set<BlockLink>();
  group.add(link);
  links.set(id, group);
  listeners.forEach(notify => notify());
  return () => {
    if (!group.delete(link)) return;
    if (!group.size) links.delete(id);
    listeners.forEach(notify => notify());
  };
}
export function findBlock(tool: ToolRef) {
  const group = links.get(key(tool));
  return group?.size === 1 ? group.values().next().value : undefined;
}

export function registerChatTarget(topicId: string, target: ChatTarget) {
  const group = chats.get(topicId) ?? new Set<ChatTarget>();
  group.add(target);
  chats.set(topicId, group);
  return () => {
    group.delete(target);
    if (!group.size) chats.delete(topicId);
  };
}

let pending: { id: string; cancel: () => void } | undefined;
export function locatingTopic(topicId: string | null) {
  return pending?.id === "chat:" + topicId;
}
function showing(id: string) {
  const { activeTabId, splits } = getWorkspaceTabs();
  return activeTabId === id || splits.some(({ leftTabId, rightTabId }) =>
    (leftTabId === activeTabId && rightTabId === id) || (rightTabId === activeTabId && leftTabId === id));
}

// A split can have both endpoints visible. Only activate a tab if it is hidden.
const commands = new Map<string, (commandId: string) => boolean>();
export function registerCommands(sessionId: string, reveal: (commandId: string) => boolean) {
  commands.set(sessionId, reveal);
  return () => { if (commands.get(sessionId) === reveal) commands.delete(sessionId); };
}

export function locateCommand(ref: CommandRef, topicId?: string) {
  const reveal = commands.get(ref.sessionId);
  if (!reveal) return warning("原终端已关闭");
  navigate({ ...ref, reveal: () => reveal(ref.commandId) }, topicId, () => commands.get(ref.sessionId) === reveal);
}

export function locateBlock(link: BlockLink, destination: "chat" | "terminal") {
  navigate(link, link.tool.topicId, () => findBlock(link.tool) === link, destination === "chat" ? link : undefined);
}

function navigate(link: CommandRef & { reveal: () => boolean }, topicId: string | undefined, exists: () => boolean, chatLink?: BlockLink) {
  pending?.cancel();
  const id = chatLink ? "chat:" + topicId : "terminal:" + link.tabId;
  const valid = () => exists() && getTerminalSessionId(link.tabId) === link.sessionId;
  if (!valid()) return warning("命令已失效或终端已重新连接");
  if (topicId && !getWorkspaceNav().chat.topics.some(topic =>
    topic.id === topicId && topic.terminalTabId === link.tabId)) return warning("原对话已删除或绑定已变化");
  if (!getWorkspaceTabs().tabs.some(tab => tab.id === id)) return warning("原对话或终端已关闭");
  schedule(id, () => {
    if (!showing(id)) activateWorkspaceTab(id, { restoreHostSplit: false });
  }, () => {
    if (!valid()) return "命令已滚出历史或会话已变化";
    if (chatLink) return revealChat(chatLink.tool.topicId, chatLink);
    return link.reveal() ? "done" : "pending";
  });
}

function revealChat(topicId: string, link: BlockLink | MessageSource) {
  for (const reveal of chats.get(topicId) ?? []) {
    const result = reveal(link);
    if (result === "done") return "done";
    if (result === "missing") return "原消息已删除或不在当前历史中";
  }
  return "pending";
}

// A saved message remains readable without its original PTY. Never reopen SSH to locate it.
export function locateMessage(source: MessageSource) {
  const topic = () => getWorkspaceNav().chat.topics.find(t => t.id === source.topicId &&
    t.agentId === source.agentId && Boolean(t.terminalTabId) === (source.surface === "terminal"));
  const original = topic();
  if (!original) return warning("原对话已删除或绑定已变化");
  const id = "chat:" + source.topicId;
  schedule(id, () => {
    if (showing(id)) return;
    openWorkspaceTab("chat", source.topicId, false);
    activateWorkspaceTab(id, { restoreHostSplit: !!getTerminalSessionId(original.terminalTabId) });
  }, () => topic() ? revealChat(source.topicId, source) : "原对话已删除或绑定已变化");
}

function schedule(id: string, open: () => void, reveal: () => string) {
  pending?.cancel();
  let frame = 0;
  const cancel = () => {
    cancelAnimationFrame(frame);
    window.removeEventListener("wheel", cancel, true);
    window.removeEventListener("pointerdown", cancel, true);
    pending = undefined;
  };
  pending = { id, cancel };
  window.addEventListener("wheel", cancel, true);
  window.addEventListener("pointerdown", cancel, true);
  open();
  const deadline = performance.now() + 2000;
  const step = () => {
    if (!showing(id)) return cancel();
    const result = reveal();
    if (result === "done") return cancel();
    if (result !== "pending" || performance.now() >= deadline) {
      cancel();
      return warning(result === "pending" ? "无法定位，请检查目标面板是否已就绪" : result);
    }
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
}
