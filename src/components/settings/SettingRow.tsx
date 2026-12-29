import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

interface SettingRowProps {
  label: string;
  hint?: ReactNode;
  icon?: LucideIcon;
  labelId?: string;
  htmlFor?: string;
  children: ReactNode;
}

export default function SettingRow({ icon: Icon, label, labelId, htmlFor, hint, children }: SettingRowProps) {
  return (
    <div className="setting-row">
      {Icon && <Icon className="setting-glyph" aria-hidden />}
      <div className="setting-caption">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span id={labelId}>{label}</span>}
        {hint && <small>{hint}</small>}
      </div>
      {children}
    </div>
  );
}
