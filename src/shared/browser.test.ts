import { describe, expect, it } from "vitest";
import { browserTabLabel } from "./browser";

describe("browserTabLabel", () => {
  it("prefers a real page title", () => {
    expect(browserTabLabel({ title: "文档", url: "https://example.com/docs" })).toBe("文档");
  });

  it("falls back to the hostname for a blank title", () => {
    expect(browserTabLabel({ title: "新标签页", url: "https://example.com/path" })).toBe("example.com");
    expect(browserTabLabel({ title: "", url: "about:blank" })).toBe("新标签页");
    expect(browserTabLabel({ title: "about:blank", url: "about:blank" })).toBe("新标签页");
  });
});
