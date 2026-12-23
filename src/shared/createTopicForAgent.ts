import type { AgentConfig } from "./agent";
import type { ChatTopic } from "./chatSession";

export async function createTopicForAgent(agent: AgentConfig) {
  const result = (await window.electronAPI.invoke("chat:topics:create", {
    name: "",
    agentId: agent.id,
    chatMode: agent.chatMode,
    ...(agent.knowledgeBaseIds.length > 0 ? { knowledgeBaseIds: agent.knowledgeBaseIds } : {}),
  })) as { ok?: boolean; topic?: ChatTopic };
  window.dispatchEvent(new CustomEvent("chat:topics-changed"));
  return result?.ok ? (result.topic ?? null) : null;
}
