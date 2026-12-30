import { FolderGit2, Server, SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";
import { kindName, type ResourceTarget } from "../shared/resources";
import type { ChatRailTopic } from "../shared/workspaceNav";

const icons = { host: Server, project: FolderGit2, terminal: SquareTerminal };

export default function ChatBindingIcon({ topic, pin, size, children }: {
  topic?: ChatRailTopic;
  pin?: ResourceTarget;
  size: number;
  children?: ReactNode;
}) {
  const kind = topic?.terminalTabId ? "terminal" : pin?.kind;
  const Icon = kind && icons[kind];
  if (!Icon) return children ?? null;
  const label = pin?.kind === kind && pin.name ? `${kindName[kind]} · ${pin.name}` : kindName[kind];
  return <Icon size={size} aria-label={label}><title>{label}</title></Icon>;
}
