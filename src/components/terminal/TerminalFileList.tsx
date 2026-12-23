import { useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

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
    estimateSize: () => 32,
    overscan: 6,
  });
  return (
    <div className="sf-list" ref={list}>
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
