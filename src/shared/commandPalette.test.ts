import { describe, expect, it } from "vitest";
import { filterCommands } from "./commandPalette";

describe("filterCommands", () => {
  const items = [
    { id: "1", kind: "topic" as const, title: "发布说明", detail: "智能体" },
    { id: "2", kind: "settings" as const, title: "Live2D 配置" },
    { id: "3", kind: "knowledge" as const, title: "工作笔记" },
  ];

  it("returns the available items when the query is empty", () => {
    expect(filterCommands(items, "  ")).toHaveLength(3);
  });

  it("keeps later jump targets reachable when the query is empty", () => {
    const many = Array.from({ length: 16 }, (_, index) => ({
      id: String(index),
      kind: "settings" as const,
      title: `设置 ${index}`,
    }));
    many.push({ id: "topic", kind: "topic", title: "发布说明" });
    expect(filterCommands(many, "").some((item) => item.id === "topic")).toBe(true);
  });

  it("matches title and detail", () => {
    expect(filterCommands(items, "live2d").map((item) => item.id)).toEqual(["2"]);
    expect(filterCommands(items, "智能体").map((item) => item.id)).toEqual(["1"]);
  });
});
