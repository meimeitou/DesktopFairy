import type { ChatRailTopic } from "./workspaceNav";
import type { WorkspaceSplit } from "./workspaceTabs";

type Topic = Pick<ChatRailTopic, "id" | "terminalTabId">;
export type TerminalTopicIntent = "task" | "restore" | "browse" | "history";

/** A terminal can have multiple branches. An unrelated split or a resource pin is not a binding. */
export function matchTerminalTopic<T extends Topic>(
  tabId: string,
  topics: readonly T[],
  options: {
    activeTopicId: string | null;
    splits: readonly WorkspaceSplit[];
    intent: TerminalTopicIntent;
    topicId?: string;
  },
) {
  const matches = topics.filter(topic => topic.terminalTabId === tabId);
  if (options.topicId) {
    // A deleted or rebound explicit destination must never fall through to a different branch.
    return { topic: matches.find(topic => topic.id === options.topicId), ambiguous: false };
  }
  const terminal = `terminal:${tabId}`;
  const pair = options.splits.find(s => s.leftTabId === terminal || s.rightTabId === terminal);
  const other = pair?.leftTabId === terminal ? pair.rightTabId : pair?.leftTabId;
  const paired = matches.find(topic => `chat:${topic.id}` === other);
  // History must restore both visible panes, even when the terminal was manually paired with an unrelated tab.
  if (paired || (pair && options.intent === "history")) return { topic: paired, ambiguous: false };
  if (matches.length <= 1) return { topic: matches[0], ambiguous: false };

  const active = matches.find(topic => topic.id === options.activeTopicId);
  const canBrowse = options.intent === "browse" || options.intent === "history";
  const topic = active ?? (canBrowse ? matches[0] : undefined);
  return { topic, ambiguous: !topic };
}
