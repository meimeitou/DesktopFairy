import { useId, useState } from "react";
import { ArrowUpRight, Check, FileText, Puzzle, RotateCcw } from "lucide-react";
import { Button, Markdown } from "@cherrystudio/ui";
import { useConfirm } from "../../../hooks/useConfirm";
import { DEFAULT_SOUL, type AgentConfig } from "../../../shared/agent";
import { openPiPlugins } from "../../../shared/workspaceTabs";
import { useSettingsPersistError } from "../../../shared/settingsStore";

interface Props {
  agent: AgentConfig;
  onChange: (patch: Partial<AgentConfig>) => void;
  onClose?: () => void;
}

export default function AgentPromptSection({ agent, onChange, onClose }: Props) {
  const [preview, setPreview] = useState(false);
  const error = useSettingsPersistError();
  const { confirm, dialog } = useConfirm();
  const id = useId();

  async function restore() {
    if (await confirm({ title: "恢复默认提示词？", content: "当前智能体的系统提示词会替换为默认内容。", okText: "恢复默认" })) {
      onChange({ soul: DEFAULT_SOUL });
    }
  }

  return (
    <section aria-label="系统提示词">
      <div className="agent-prompt-head">
        <h3>系统提示词</h3>
        <Button size="sm" variant="ghost" disabled={agent.soul === DEFAULT_SOUL} onClick={restore}>
          <RotateCcw size={14} />恢复默认
        </Button>
      </div>
      <p className="agent-prompt-intro">定义智能体的角色、工作方式和执行规则。</p>
      <div className="agent-prompt-editor">
        <div className="agent-prompt-bar">
          <FileText size={16} /><strong>Markdown</strong>
          <div className="iris-segments">
            <button aria-pressed={!preview} onClick={() => setPreview(false)}>编辑</button>
            <button aria-pressed={preview} onClick={() => setPreview(true)}>预览</button>
          </div>
        </div>
        {preview ? (
          <div className="agent-prompt-content chat-markdown"><Markdown id={id}>{agent.soul}</Markdown></div>
        ) : (
          <textarea className="agent-prompt-content" aria-label="系统提示词" spellCheck={false}
            value={agent.soul} placeholder="描述智能体的角色和工作方式…"
            onChange={(event) => onChange({ soul: event.target.value })} />
        )}
        <div className="agent-prompt-status">
          <span>{agent.soul.length} 字符</span>
          {error ? <strong role="alert">{error}</strong> : <><Check size={14} />自动保存</>}
        </div>
      </div>
      <div className="agent-prompt-route">
        <Puzzle size={16} />共享记忆由 Pi 插件管理。
        <Button size="sm" variant="ghost" onClick={() => { onClose?.(); openPiPlugins(true); }}>
          管理插件<ArrowUpRight size={14} />
        </Button>
      </div>
      {dialog}
    </section>
  );
}
