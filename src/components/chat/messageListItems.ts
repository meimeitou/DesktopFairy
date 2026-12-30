import type { ChatMsg } from "../../shared/chatMessages";

export type MessageListItem =
  | { kind: "clear"; id: string; compacted?: boolean }
  | { kind: "tool"; id: string; msg: ChatMsg }
  | { kind: "message"; id: string; msg: ChatMsg; recall?: ChatMsg };

export function buildMessageListItems(messages: ChatMsg[]): MessageListItem[] {
  const rows: MessageListItem[] = [];
  for (const msg of messages) {
    if (msg.type === "clear") {
      rows.push({ kind: "clear", id: msg.id, ...(msg.contextCheckpoint ? { compacted: true } : {}) });
    } else if (msg.type === "tool") {
      rows.push({ kind: "tool", id: msg.id, msg });
    } else {
      const previous = rows.at(-1);
      if (msg.role === "assistant" && previous?.kind === "tool" && previous.msg.toolCallId?.startsWith("df-memory-recall-")) {
        rows.pop();
        rows.push({ kind: "message", id: msg.id, msg, recall: previous.msg });
      } else rows.push({ kind: "message", id: msg.id, msg });
    }
  }
  return rows;
}

/** A target chip shows intent. Only tool events establish that a tool ran. */
export function resourceRepliesWithoutTools(messages: ChatMsg[], streaming: boolean): Set<string> {
  const ids = new Set<string>();
  let scoped = false;
  let reply: string | undefined;
  for (const msg of messages) {
    if (msg.type === "clear" || msg.role === "user") {
      if (reply) ids.add(reply);
      scoped = msg.type !== "clear" && !!msg.resourceTarget;
      reply = undefined;
    } else if (scoped && msg.type === "tool") {
      if (msg.toolCallId?.startsWith("df-memory-recall-")) continue;
      scoped = false;
      reply = undefined;
    } else if (scoped && msg.role === "assistant" && !msg.error && msg.content) {
      reply = msg.id;
    }
  }
  if (reply && !streaming) ids.add(reply);
  return ids;
}

/** First assistant reply after a user message or context clear keeps the avatar. */
export function assistantAvatarMessageIds(messages: ChatMsg[]): Set<string> {
  const ids = new Set<string>();
  let shown = false;
  for (const msg of messages) {
    if (msg.type === "clear" || msg.role === "user") {
      shown = false;
      continue;
    }
    if (msg.role !== "assistant" || msg.type === "tool" || shown) continue;
    ids.add(msg.id);
    shown = true;
  }
  return ids;
}

/**
 * Reuse previous list-item object refs when underlying ChatMsg refs are unchanged.
 * Keeps unchanged tool rows stable during text-stream updates.
 *
 * Streaming almost always changes only the last item. Scanning from the tail
 * terminates in O(1) for that case instead of walking the full list forward.
 */
export function reuseStableMessageListItems(
  next: MessageListItem[],
  prev: MessageListItem[] | null,
): MessageListItem[] {
  if (!prev || prev.length === 0) return next;

  const sameLength = next.length === prev.length;

  if (!sameLength) {
    // Messages were added or removed. Reuse any stable prefix, then accept
    // new items from the first structural difference onward.
    const minLen = Math.min(next.length, prev.length);
    let firstDiff = minLen;
    for (let i = 0; i < minLen; i++) {
      const item = next[i], old = prev[i];
      if (old.kind !== item.kind || old.id !== item.id) { firstDiff = i; break; }
      if (item.kind === "message" && old.kind === "message" && old.recall !== item.recall) { firstDiff = i; break; }
      if (item.kind !== "clear" && old.kind !== "clear" && old.msg !== item.msg) { firstDiff = i; break; }
    }
    if (firstDiff === minLen && next.length === prev.length) return prev;
    const out = next.slice();
    for (let i = 0; i < firstDiff; i++) out[i] = prev[i];
    return out;
  }

  // Same length: scan every item, keeping prev refs where nothing changed.
  // Streaming almost always changes only the last item — we still visit each
  // position, but the assignment only fires when the item actually differs.
  let anyChanged = false;
  const out = prev.slice(); // start from prev so unchanged items keep their refs
  for (let i = next.length - 1; i >= 0; i--) {
    const item = next[i], old = prev[i];
    const changed =
      old.kind !== item.kind ||
      old.id !== item.id ||
      (item.kind === "message" && old.kind === "message" && old.recall !== item.recall) ||
      (item.kind !== "clear" && old.kind !== "clear" && old.msg !== item.msg);
    if (changed) {
      out[i] = next[i];
      anyChanged = true;
    }
  }
  return anyChanged ? out : prev;
}

export function messageListStickKey(messages: ChatMsg[]): string {
  const last = messages[messages.length - 1];
  if (!last) return "empty";
  // Tool status changes drive expand/collapse height even when the trailing
  // assistant placeholder text is still empty — include a short tool signature.
  let toolSig = "";
  const from = Math.max(0, messages.length - 12);
  for (let i = from; i < messages.length; i++) {
    const m = messages[i];
    if (m.type !== "tool") continue;
    toolSig += `${m.id}:${m.toolStatus ?? ""};`;
  }
  // Final reply may sit above a trailing tool row; follow that text too.
  let replySig = "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "assistant" || m.type === "tool" || m.type === "clear") {
      continue;
    }
    replySig = `${m.id}:${m.content.length}:${(m.reasoning ?? "").length}`;
    break;
  }
  return `${last.id}:${last.content.length}:${(last.reasoning ?? "").length}:${messages.length}:${replySig}:${toolSig}`;
}
