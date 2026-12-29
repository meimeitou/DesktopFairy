import { useAnchoredPanel } from "../../hooks/useAnchoredPanel";
import { Brain, ChevronDown } from "lucide-react";
import { Button } from "@cherrystudio/ui";

import { useState, useRef, useEffect, useId } from "react";
import type { ReasoningEffort } from "../../shared/reasoningEffort";
import "./ReasoningEffortSelector.css";

interface Props {
  value: ReasoningEffort;
  onChange: (value: ReasoningEffort) => void;
  disabled?: boolean;
}

const LEVELS = ["default", "low", "medium", "high"] as const;
const LABELS: Record<ReasoningEffort, string> = {
  default: "默认", low: "低", medium: "中", high: "高",
};

export default function ReasoningEffortSelector({ value, onChange, disabled = false }: Props) {
  const [open, setOpen] = useState(false);
  const sliderRef = useRef<HTMLInputElement>(null);
  const panelId = useId();
  const isDefault = value === "default";
  const index = LEVELS.indexOf(value);
  const visible = open && !disabled;
  const panelRef = useAnchoredPanel(visible, {
    align: "end", width: 200, gap: 8, onDismiss: () => setOpen(false),
  });

  useEffect(() => {
    if (visible) sliderRef.current?.focus({ preventScroll: true });
  }, [visible]);

  const selectLevel = (position: number) => {
    if (!disabled) onChange(LEVELS[position]);
  };

  return (
    <div className="reasoning-effort-selector">
      <Button variant="ghost" size="sm" className={`reasoning-effort-trigger${visible ? " open" : ""}`} onClick={() => setOpen((previous) => !previous)} disabled={disabled} title={`思考强度：${LABELS[value]}`} aria-label={`思考强度：${LABELS[value]}`} aria-haspopup="dialog" aria-expanded={visible} aria-controls={visible ? panelId : undefined}>
        <Brain size={15} /> {LABELS[value]} <ChevronDown size={12} />
      </Button>
      {visible && (
        <div id={panelId} ref={panelRef} className="reasoning-effort-panel" role="dialog" aria-label="思考强度">
          <div className="reasoning-effort-panel-header">
            <span>思考强度</span>
          </div>
          <input
            ref={sliderRef}
            className={`reasoning-effort-slider${isDefault ? " is-default" : ""}`}
            type="range"
            min={0}
            max={3}
            step={1}
            value={index}
            aria-label="思考强度"
            aria-valuetext={isDefault ? "默认，跟随模型" : LABELS[value]}
            onChange={(event) => selectLevel(Number(event.target.value))}
          />
          <div className="reasoning-effort-ticks" aria-hidden="true">
            {LEVELS.map((level) => <span key={level} className={value === level ? "selected" : undefined}>{LABELS[level]}</span>)}
          </div>
        </div>
      )}
    </div>
  );
}
