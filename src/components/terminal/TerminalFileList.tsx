import { useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { File, FileCode2, FileCog, FileKey, FileText, Folder, Braces, Container, Link2 } from "lucide-react";

const ROW_HEIGHT = 36;
const fileIcons = [
  [/^dockerfile/i, Container, "#44aaca"],
  [/^\.env|\.(key|pem)$/i, FileKey, "var(--bone-500)"],
  [/\.(conf|ini|toml|ya?ml)$/i, FileCog, "var(--iris)"],
  [/\.json$/i, Braces, "var(--amber)"],
  [/\.(md|txt|log)$/i, FileText, "#688ce2"],
  [/\.(jsx?|tsx?|py|sh|css|html|go|rs)$/i, FileCode2, "var(--success)"],
] as const;

export function FileGlyph({ name, folder, link }: { name: string; folder: boolean; link?: boolean }) {
  if (folder) return <Folder size={16} color="#89a0ec" fill="#a2b7ff" />;
  if (link) return <Link2 size={16} />;
  const match = fileIcons.find(([pattern]) => pattern.test(name));
  const Icon = match?.[1] ?? File;
  return <Icon size={16} color={match?.[2] ?? "var(--bone-500)"} />;
}

// Keep the selection and its anchor in the complete directory. Only the DOM
// window changes while scrolling, including during a Shift selection.
export default function FileList({
  count,
  render,
}: {
  count: number;
  render: (index: number) => React.ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const large = count > 100;
  const virtual = useVirtualizer({
    count,
    enabled: large,
    getScrollElement: () => list.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 6,
  });
  return (
    <div className="sf-list" ref={list} style={{ "--sf-row-height": ROW_HEIGHT + "px" } as React.CSSProperties}>
      {!count && <p>空目录</p>}
      {large ? (
        <div style={{ height: virtual.getTotalSize(), position: "relative" }}>
          {virtual.getVirtualItems().map(({ index, start, size }) => (
            <div key={index} style={{ position: "absolute", top: start, width: "100%", height: size }}>
              {render(index)}
            </div>
          ))}
        </div>
      ) : (
        Array.from({ length: count }, (_, index) => render(index))
      )}
    </div>
  );
}
