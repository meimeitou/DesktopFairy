import { describe, expect, it } from "vitest";
import { pathMatches, pathQuery, type Listing } from "./filePathSearch";

const listing: Listing = {
  folder: "/",
  entries: [
    { name: "catalog", dir: true, size: 0 },
    { name: "log", dir: false, size: 1 },
    { name: "Logs", dir: true, size: 0 },
    { name: ".log", dir: false, size: 1 },
    { name: "项目 A", dir: true, size: 0 },
  ],
};

describe("terminal file path suggestions", () => {
  it("looks inside the current folder on click or when searching by name", () => {
    expect(pathQuery("/root", "/root", false)).toEqual({ parent: "/root", query: "" });
    expect(pathQuery("日志", "/root", false)).toEqual({ parent: "/root", query: "日志" });
  });

  it("resolves just the parent and preserves spaces, percent signs and local home paths", () => {
    expect(pathQuery("/ro", "/work", false)).toEqual({ parent: "/", query: "ro" });
    expect(pathQuery("/var/lo", "/", false)).toEqual({ parent: "/var", query: "lo" });
    expect(pathQuery("项目 A/%20", "/", false)).toEqual({ parent: "/项目 A", query: "%20" });
    expect(pathQuery("~/Docs/", "/tmp", true)).toEqual({ parent: "~/Docs", query: "" });
  });

  it("ranks exact matches before prefixes and substrings, respecting hidden files", () => {
    expect(pathMatches(listing, "LOG", false, false).map(item => item.path))
      .toEqual(["/log", "/Logs", "/catalog"]);
    expect(pathMatches(listing, ".log", true, false)[0].path).toBe("/.log");
  });

  it("only suggests folders for uploads", () => {
    expect(pathMatches(listing, "log", true, true).map(item => item.name)).toEqual(["Logs", "catalog"]);
  });

  it("filters before limiting a large result set", () => {
    const entries = Array.from({ length: 1200 }, (_, i) => ({ name: "item-" + i, dir: false, size: 1 }));
    const view = { folder: "/work", entries };
    expect(pathMatches(view, "", true, false)).toHaveLength(30);
    expect(pathMatches(view, "1199", true, false)[0].path).toBe("/work/item-1199");
  });
});

it("uses client drive and UNC syntax only for Windows local suggestions", () => {
  const query = (text: string) => pathQuery(text, "C:\\项目", true, true);
  expect(query("D:\\文")).toEqual({ parent: "D:\\", query: "文" });
  expect(query("D:/工作 区/示")).toEqual({ parent: "D:\\工作 区", query: "示" });
  expect(query("~\\.ssh\\")).toEqual({ parent: "~\\.ssh", query: "" });
  expect(query("\\\\server\\share\\文")).toEqual({ parent: "\\\\server\\share", query: "文" });
  expect(query("notes\\A")).toEqual({ parent: "C:\\项目\\notes", query: "A" });
  expect(pathQuery("D:\\abc", "/srv", false, true)).toEqual({ parent: "/srv", query: "D:\\abc" });
  expect(pathQuery("D:\\abc", "/Users/me", true)).toEqual({ parent: "/Users/me", query: "D:\\abc" });
});
