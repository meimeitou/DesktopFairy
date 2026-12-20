import { Button } from "@cherrystudio/ui";

import {
  PERSONAL_ASSISTANT_ID,
  type AgentConfig,
} from "../../shared/agent";

interface Props {
  agent?: AgentConfig;
  /** 锚点（视口坐标）：菜单在锚点右侧展开 */
  x: number;
  y: number;
  onNewChat?: (agentId: string) => void;
  onRename?: (agentId: string) => void;
  onEdit: (agentId: string) => void;
  onDuplicate: (agent: AgentConfig) => void;
  onRequestDelete: (agentId: string) => void;
}

export default function AgentContextMenu({
  agent,
  x,
  y,
  onNewChat,
  onRename,
  onEdit,
  onDuplicate,
  onRequestDelete,
}: Props) {
  if (!agent) return null;
  const locked = agent.id === PERSONAL_ASSISTANT_ID;
  const lockTitle = "默认智能体不可删除";
  return (
    <div className="agent-context-menu" style={{ left: x, top: y }} role="menu">
      {onNewChat && (
        <Button variant="ghost" size="sm" onClick={() => onNewChat(agent.id)}>
          新对话
        </Button>
      )}
      {onRename && (
        <Button variant="ghost" size="sm" onClick={() => onRename(agent.id)}>
          重命名
        </Button>
      )}
      <Button variant="ghost" size="sm" onClick={() => onEdit(agent.id)}>
        智能体设置…
      </Button>
      <Button variant="ghost" size="sm" onClick={() => onDuplicate(agent)}>
        复制
      </Button>
      <Button variant="ghost" size="sm" className="agent-menu-delete-btn" disabled={locked} title={locked ? lockTitle : undefined} onClick={() => {
          if (!locked) onRequestDelete(agent.id);
        }}>
        删除智能体
      </Button>
    </div>
  );
}
