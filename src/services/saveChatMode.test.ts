import { afterEach, expect, it, vi } from "vitest";
import { saveChatMode } from "./saveChatMode";

afterEach(() => vi.unstubAllGlobals());

it("updates the displayed permission only after the topic and mode are acknowledged", async () => {
  const invoke = vi.fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValueOnce({ ok: true, topic: { id: "other", chatMode: "plan" } })
    .mockResolvedValueOnce({ ok: true, topic: { id: "t", chatMode: "full-auto" } })
    .mockResolvedValueOnce({ ok: true, topic: { id: "t", chatMode: "plan" } });
  vi.stubGlobal("window", { electronAPI: { invoke } });
  for (let i = 0; i < 4; i++) expect(await saveChatMode("t", "plan")).toBe(false);
  expect(await saveChatMode("t", "plan")).toBe(true);
  expect(invoke).toHaveBeenCalledWith("chat:topics:updateMeta", { topicId: "t", chatMode: "plan" });
});
