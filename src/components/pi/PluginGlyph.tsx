import {
  BookOpenText, Bookmark, Braces, FileSearch, GitBranch, GitCommitHorizontal,
  Globe, ListTodo, Network, NotebookPen,
} from "lucide-react";
import "./PluginGlyph.css";
import { MEMORY_ID } from "../../shared/piPlugins";

const glyphs = [GitBranch, GitCommitHorizontal, FileSearch, NotebookPen, Braces, Bookmark, ListTodo, Globe, Network, BookOpenText];

function packageGlyph(id: string) {
  if (/commit/i.test(id)) return 1;
  if (/git|branch/i.test(id)) return 0;
  if (/doc|search|find/i.test(id)) return 2;
  if (/note|memory/i.test(id)) return 3;
  if (/code|review/i.test(id)) return 4;
  if (/bookmark|mark/i.test(id)) return 5;
  return Array.from(id).reduce((hash, c) => hash * 31 % 997 + c.charCodeAt(0), 0) % 6;
}

export default function PluginGlyph({ id, size = 46 }: { id: string; size?: number }) {
  const fixed: Record<string, number> = { [MEMORY_ID]: 9, todo: 6, "pi-web-core": 7, "Pi MCP": 8 };
  const index = Object.hasOwn(fixed, id) ? fixed[id] : packageGlyph(id);
  const Icon = glyphs[index];
  return (
    <span className={`pi-glyph pi-glyph-${index}`} style={{ width: size, height: size }}>
      <Icon size={Math.round(size * 0.55)} strokeWidth={1.9} />
    </span>
  );
}
