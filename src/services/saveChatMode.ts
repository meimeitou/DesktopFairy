import type { ChatMode } from "../shared/chatMode";

export async function saveChatMode(topicId: string, chatMode: ChatMode): Promise<boolean> {
  try {
    const result = await window.electronAPI.invoke("chat:topics:updateMeta", {
      topicId, chatMode,
    }) as { ok: boolean; topic?: { id: string; chatMode: ChatMode } };
    return result?.ok === true && result.topic?.id === topicId && result.topic.chatMode === chatMode;
  } catch {
    return false;
  }
}
