import { Button } from "@cherrystudio/ui";

import { useEffect, useState } from "react";
import type { AppSettings } from "../../../shared/settings";
import McpServersPanel from "./mcp/McpServersPanel";
import SkillsPanel from "./skills/SkillsPanel";
import PiExtensionsPanel from "./PiExtensionsPanel";

type ToolsSection = "mcp" | "skills" | "pi";

const SECTIONS: { id: ToolsSection; label: string }[] = [
  { id: "mcp", label: "MCP 服务器" },
  { id: "skills", label: "技能" },
  { id: "pi", label: "Pi 扩展" },
];

interface Props {
  settings: AppSettings;
}

export default function ToolsSettingsSection({ settings }: Props) {
  const [section, setSection] = useState<ToolsSection>("mcp");
  useEffect(() => {
    const reveal = () => setSection("mcp");
    window.addEventListener("settings:open-mcp", reveal);
    return () => window.removeEventListener("settings:open-mcp", reveal);
  }, []);

  return (
    <div className="agent-settings">
      <nav className="agent-section-nav" aria-label="工具配置分区">
        {SECTIONS.map((item) => (
          <Button variant="ghost" key={item.id} className={`agent-section-nav-item${section === item.id ? " active" : ""}`} aria-current={section === item.id ? "page" : undefined} onClick={() => setSection(item.id)}>
            {item.label}
          </Button>
        ))}
      </nav>

      <div className="agent-section-body" key={section}>
        {section === "mcp" ? (
          <McpServersPanel settings={settings} />
        ) : section === "skills" ? (
          <SkillsPanel settings={settings} />
        ) : (
          <PiExtensionsPanel settings={settings} />
        )}
      </div>
    </div>
  );
}
