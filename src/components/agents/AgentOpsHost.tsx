import { useCallback, useEffect, useState } from "react";
import { useConfirm } from "../../hooks/useConfirm";
import {
  PERSONAL_ASSISTANT_ID,
  type AgentConfig,
} from "../../shared/agent";
import type { ChatTopic } from "../../shared/chatSession";
import {
  appendAgentToSettings,
  removeAgentFromSettings,
} from "../../shared/settings";
import { getSettingsSnapshot, setSettings } from "../../shared/settingsStore";
import { selectChatTopic, showWorkspaceSurface } from "../../shared/workspaceNav";
import AgentSettingsModal from "./AgentSettingsModal";

const api = window.electronAPI;

function newAgentId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `agent-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function createTopicForAgent(agent: AgentConfig) {
  const result = (await api.invoke("chat:topics:create", {
    name: "",
    agentId: agent.id,
    chatMode: agent.chatMode,
    ...(agent.knowledgeBaseIds.length > 0 ? { knowledgeBaseIds: agent.knowledgeBaseIds } : {}),
  })) as { ok?: boolean; topic?: ChatTopic };
  window.dispatchEvent(new CustomEvent("chat:topics-changed"));
  return result?.ok ? result.topic ?? null : null;
}

export default function AgentOpsHost() {
  const { confirm, dialog } = useConfirm();
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const openChat = useCallback((topicId?: string | null) => {
    showWorkspaceSurface("chat");
    if (topicId) selectChatTopic(topicId);
  }, []);

  useEffect(() => {
    const onCreate = () => setCreating(true);
    const onEdit = (event: Event) => {
      const agentId = (event as CustomEvent<string>).detail;
      if (agentId) setEditingId(agentId);
    };
    const onDuplicate = (event: Event) => {
      const agentId = (event as CustomEvent<string>).detail;
      const current = getSettingsSnapshot();
      const agent = current.agents.find((item) => item.id === agentId);
      if (!agent) return;
      const copy: AgentConfig = {
        ...agent,
        id: newAgentId(),
        builtinRole: undefined,
        name: `${agent.name}副本`,
      };
      setSettings(appendAgentToSettings(current, copy));
      setEditingId(copy.id);
    };
    const onDelete = (event: Event) => {
      const agentId = (event as CustomEvent<string>).detail;
      const current = getSettingsSnapshot();
      const agent = current.agents.find((item) => item.id === agentId);
      if (
        !agent ||
        agent.id === PERSONAL_ASSISTANT_ID
      ) {
        return;
      }
      void (async () => {
        const store = (await api.invoke("chat:topics:list")) as { topics?: ChatTopic[] };
        const doomed = (store.topics || []).filter((topic) => topic.agentId === agent.id);
        const ok = await confirm({
          title: `删除「${agent.name}」？`,
          okText: "删除",
          content: doomed.length > 0 ? `将同时删除其 ${doomed.length} 个会话。` : "删除后无法恢复。",
        });
        if (!ok) return;
        for (const topic of doomed) {
          await api.invoke("chat:topics:delete", topic.id);
          void api.invoke("browser:ui", { action: "discard", topicId: topic.id });
        }
        setSettings(removeAgentFromSettings(getSettingsSnapshot(), agent.id));
        const leftover = (await api.invoke("chat:topics:list")) as { topics?: ChatTopic[] };
        for (const topic of leftover.topics || []) {
          if (topic.agentId !== agent.id) continue;
          await api.invoke("chat:topics:delete", topic.id);
        }
        window.dispatchEvent(new CustomEvent("chat:topics-changed"));
      })();
    };
    window.addEventListener("chat:create-agent", onCreate);
    window.addEventListener("chat:edit-agent", onEdit);
    window.addEventListener("chat:duplicate-agent", onDuplicate);
    window.addEventListener("chat:delete-agent", onDelete);
    return () => {
      window.removeEventListener("chat:create-agent", onCreate);
      window.removeEventListener("chat:edit-agent", onEdit);
      window.removeEventListener("chat:duplicate-agent", onDuplicate);
      window.removeEventListener("chat:delete-agent", onDelete);
    };
  }, [confirm]);

  return (
    <>
      <AgentSettingsModal
        open={creating || !!editingId}
        agentId={editingId}
        creating={creating && !editingId ? {} : undefined}
        onCreated={(agentId) => {
          const agent = getSettingsSnapshot().agents.find((item) => item.id === agentId);
          setCreating(false);
          setEditingId(agentId);
          setSettings((prev) => ({ ...prev, activeChatAgentId: agentId }));
          if (agent) void createTopicForAgent(agent).then((topic) => openChat(topic?.id));
        }}
        onClose={() => {
          setCreating(false);
          setEditingId(null);
        }}
      />
      {dialog}
    </>
  );
}
