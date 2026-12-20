import type { SidebarGroup } from "../components/terminal/terminalSidebarGroups";
import type { WorkspaceNavState } from "./workspaceNav";

export function activeChatAgentId(nav: WorkspaceNavState, fallbackAgentId?: string) {
  const topic = nav.chat.topics.find((item) => item.id === nav.chat.activeTopicId);
  return topic?.agentId || fallbackAgentId;
}

export function activeHostGroup(groups: SidebarGroup[], activeTabId: string) {
  if (!activeTabId) return undefined;
  return groups.find((group) => group.items.some((item) => item.tabId === activeTabId));
}

export function workspaceTabTitle(input: {
  surface: WorkspaceNavState["surface"];
  topicName?: string;
  agentName?: string;
  hostItemTitle?: string;
  hostLabel?: string;
  knowledgeName?: string;
}) {
  if (input.surface === "knowledge") return input.knowledgeName || "知识库";
  if (input.surface === "terminal") return input.hostItemTitle || input.hostLabel || "主机";
  if (input.surface === "browser") return "浏览器";
  if (input.topicName !== undefined) return input.topicName.trim() || "新对话";
  return input.agentName || "对话";
}
