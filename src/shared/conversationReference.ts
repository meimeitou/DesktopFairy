import { createDraftChannel } from "./draftChannel";
import { getTerminalSessionId } from "./terminalSessionRegistry";
import { getWorkspaceNav } from "./workspaceNav";
import { getWorkspaceTabs } from "./workspaceTabs";
import type { CommandState } from "./terminalDiagnosis";

import type { MessageSource, ReferenceContent } from "./referenceContent";
export type { ReferenceContent } from "./referenceContent";
export { withReference } from "./referenceContent";

export type ReferenceRequest = {
  destination: "terminal" | "desktop";
  source?: MessageSource;
  returnTo?: MessageSource;
  host?: string;
  verification?: string;
  agentId?: string;
  title: string;
  text?: string;
  tabId?: string;
  sessionId?: string;
  commandId?: string;
};
export type ReferenceTarget = { topicId: string; agentId: string; tabId?: string; sessionId?: string };
export type ReferenceDraft = ReferenceTarget &
  ReferenceContent & { prompt?: string; returnTo?: MessageSource };

export function chooseReferenceTarget(request: ReferenceRequest) {
  window.dispatchEvent(new CustomEvent("chat:reference", { detail: request }));
}

export function assertReferenceTarget(target: ReferenceTarget) {
  const nav = getWorkspaceNav();
  const topic = nav.chat.topics.find((t) => t.id === target.topicId);
  const active = getWorkspaceTabs().activeTabId;
  if (
    nav.settingsOpen ||
    !topic ||
    topic.agentId !== target.agentId ||
    topic.terminalTabId !== target.tabId ||
    (active !== "chat:" + topic.id && (!target.tabId || active !== "terminal:" + target.tabId))
  ) {
    throw new Error("目标对话已变化，请重新选择");
  }
  if (target.tabId && (!target.sessionId || getTerminalSessionId(target.tabId) !== target.sessionId)) {
    throw new Error("终端已断开或重连，请重新引用");
  }
}

export async function checkReferenceTerminal(target: ReferenceTarget) {
  if (!target.tabId) return;
  if (!target.sessionId || getTerminalSessionId(target.tabId) !== target.sessionId)
    throw new Error("目标终端已断开或重连，请重新选择");
  const state = (await window.electronAPI.invoke("terminal:command:state", {
    tabId: target.tabId,
    sessionId: target.sessionId,
  })) as CommandState;
  if (state.current || state.activity !== "ready") throw new Error("请等待目标终端回到空闲的 Shell 提示符");
}

// A retry or continuation can happen long after the original SSH login.
export async function checkReferenceResume(target: ReferenceTarget, originalSession?: string) {
  if (!target.tabId || !originalSession || originalSession !== target.sessionId)
    throw new Error("原终端已断开或重连，请重新引用");
  await checkReferenceTerminal(target);
  assertReferenceTarget(target);
}

export const referenceChannel = createDraftChannel<ReferenceDraft>(assertReferenceTarget);

// Shared between the two possible chat panes. Only accepted messages are persisted.
const drafts = new Map<string, ReferenceDraft>();
const listeners = new Set<() => void>();
export function subscribeReferences(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}
export function getReference(topicId?: string | null) {
  return topicId ? drafts.get(topicId) : undefined;
}
export function putReference(draft: ReferenceDraft) {
  drafts.set(draft.topicId, draft);
  listeners.forEach((notify) => notify());
}
export function removeReference(draft: ReferenceDraft) {
  if (drafts.get(draft.topicId) !== draft) return;
  drafts.delete(draft.topicId);
  listeners.forEach((notify) => notify());
}
export function pruneReferences(topics: { id: string }[]) {
  for (const item of drafts.values()) if (!topics.some((t) => t.id === item.topicId)) removeReference(item);
}
