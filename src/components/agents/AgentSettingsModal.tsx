import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@cherrystudio/ui";

import { useMemo, useState } from "react";
import { useSettings, setSettings } from "../../shared/settingsStore";
import { updateAgentInSettings, appendAgentToSettings, getDefaultAssistantModel } from "../../shared/settings";
import {
  createPersonalAssistantDefaults,
  NEW_AGENT_SOUL_TEMPLATE,
  PERSONAL_DEFAULT_DISABLED_TOOL_IDS,
  PERSONAL_ASSISTANT_ID,
  type AgentConfig,
} from "../../shared/agent";
import AgentSettingsPanel from "./AgentSettingsPanel";
import "./AgentSettingsModal.css";

interface Props {
  open: boolean;
  /** Edit an existing agent. */
  agentId: string | null;
  /** Create mode: creates on first patch. */
  creating?: { name?: string };
  onCreated?: (agentId: string) => void;
  onClose: () => void;
}

function newAgentId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `agent-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function AgentSettingsModal({
  open,
  agentId,
  creating,
  onCreated,
  onClose,
}: Props) {
  const settings = useSettings();
  const [createdId, setCreatedId] = useState<string | null>(null);
  // Draft id is assigned up front so create can use the same controls as edit,
  // including avatar upload, before the first patch materializes the agent.
  const [draftId, setDraftId] = useState(newAgentId);
  const [wasOpen, setWasOpen] = useState(open);

  // Reset create-session state when the modal closes.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (!open) {
      setCreatedId(null);
      setDraftId(newAgentId());
    }
  }

  // Resolve target: existing agent, or a draft pending creation.
  // In create mode, once the first patch materializes the agent, createdId
  // keeps subsequent patches updating that same agent instead of appending
  // a new one per keystroke.
  const existing = useMemo(
    () =>
      settings.agents.find((a) => a.id === (agentId ?? createdId)) ?? null,
    [settings.agents, agentId, createdId],
  );
  const creatingAgent = !existing && !!creating && open;
  const draftName = creating?.name?.trim() || "新智能体";

  // New assistants use the configured default, then the personal assistant's model.
  const personal = settings.agents.find(
    (a) => a.id === PERSONAL_ASSISTANT_ID,
  );
  const defaultModel = getDefaultAssistantModel(settings);
  const providerId = defaultModel?.providerId ?? personal?.providerId ?? "openai";
  const modelName = defaultModel?.modelName ?? personal?.modelName ?? "gpt-4o-mini";
  const draft = useMemo<AgentConfig | null>(() => {
    if (!creatingAgent) return null;
    return createPersonalAssistantDefaults({
      id: draftId,
      builtinRole: undefined,
      name: draftName,
      avatar: "🤖",
      description: "",
      soul: NEW_AGENT_SOUL_TEMPLATE,
      providerId,
      modelName,
      disabledToolIds: PERSONAL_DEFAULT_DISABLED_TOOL_IDS,
    });
  }, [creatingAgent, draftId, draftName, providerId, modelName]);

  const agent = existing ?? draft;
  const updateAgent = (patch: Partial<AgentConfig>) => {
    if (existing) {
      setSettings((prev) => updateAgentInSettings(prev, existing.id, patch));
      return;
    }
    if (!draft) return;
    const id = draft.id;
    setCreatedId(id);
    // Materialize with the patch applied so nothing is lost.
    setSettings((prev) =>
      appendAgentToSettings(prev, { ...draft, id, ...patch }),
    );
    onCreated?.(id);
  };

  if (!open || !agent) return null;

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) (onClose)(); }}>
      <DialogContent className={"agent-settings-modal"} style={{ maxWidth: 860 }}>
        <DialogHeader><DialogTitle>{"智能体设置"}</DialogTitle></DialogHeader>
        
      <div className="agent-settings-modal-body">
        <AgentSettingsPanel agent={agent} onChange={updateAgent} />
        {/* No onClose passed: Cherry DialogContent already renders its own close X. */}
      </div>
    
        
      </DialogContent>
    </Dialog>
  );
}