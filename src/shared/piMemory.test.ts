import { describe, expect, it } from "vitest";
import { visibleReferences, type Memory, type MemoryData } from "./piMemory";

describe("共享记忆历史引用", () => {
  const item: Memory = {
    id: "ref", scope: "global", target: "", label: "全局", text: "最新内容",
    updated: 1, removed: false, from: "测试",
  };
  const data: MemoryData = {
    enabled: true, items: [item], hosts: [{ id: "hostA", name: "主机" }], agents: [], projects: [],
    bindings: [{ topicId: "thread", projectId: "B" }],
    policy: { allowGlobal: false, confirm: true, localDefault: "global", hostDefault: "host" },
  };
  const ref = { topicId: "thread", agentId: "A" };
  const ids = [item.id];

  it("只展示仍可读取的引用，不沿用历史项目和智能体的权限", () => {
    expect(visibleReferences(data, ids, ref)).toEqual([item]);
    expect(visibleReferences({ ...data, enabled: false }, ids, ref)).toEqual([]);
    expect(visibleReferences(data, ["other"], ref)).toEqual([]);
    const visible = (changes: Partial<Memory>) =>
      visibleReferences({ ...data, items: [{ ...item, ...changes }] }, ids, ref);
    expect(visible({ removed: true })).toEqual([]);
    expect(visible({ scope: "project", target: "A" })).toEqual([]);
    expect(visible({ scope: "project", target: "B" })).toHaveLength(1);
    expect(visible({ scope: "agent", target: "B" })).toEqual([]);
    expect(visible({ scope: "agent", target: "A" })).toHaveLength(1);
  });

  it("主机身份按指纹匹配，旧卡片与多主机任务仍遵守全局开关", () => {
    const legacy = { ...ref, host: "主机" };
    const current = { ...legacy, hostId: "hostA" };
    expect(visibleReferences(data, ids, legacy)).toEqual([]);
    expect(visibleReferences(data, ids, { ...legacy, hostId: "" })).toEqual([]);
    const hostData: MemoryData = { ...data, items: [{ ...item, scope: "host", target: "hostA" }] };
    expect(visibleReferences(hostData, ids, current)).toHaveLength(1);
    expect(visibleReferences(hostData, ids, { ...ref, host: data.hosts[0] })).toHaveLength(1);
    expect(visibleReferences(hostData, ids, legacy)).toEqual([]);
    expect(visibleReferences({ ...hostData, hosts: [{ id: "hostB", name: "主机" }] }, ids, current)).toEqual([]);
  });
});
