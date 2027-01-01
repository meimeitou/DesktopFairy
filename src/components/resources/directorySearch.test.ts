import { expect, it } from "vitest";
import { directoryPath, directoryQuery, matchDirectories, sameProjectPath, windowsDirectoryInput } from "./directorySearch";

it("ranks exact, prefix, substring and ordered fuzzy matches without reordering the listing", () => {
  const entries = ["DesktopFairy", "my-dsf", "dsf-project", "DSF", "ds", "fsd"].map(name => ({ name }));
  expect(matchDirectories(entries, "dSf").map(e => e.name)).toEqual(["DSF", "dsf-project", "my-dsf", "DesktopFairy"]);
  expect(matchDirectories(entries, "")).toBe(entries);
  expect(matchDirectories(entries, "unknown")).toEqual([]);
  expect(entries[0].name).toBe("DesktopFairy");
});

it("matches Chinese, spaces, literal punctuation and decomposed names on macOS", () => {
  const entries = ["研发项目", "My App", "Cafe\u0301", ".config", "[docs]"].map(name => ({ name }));
  for (const [i, query] of ["研项", "M A", "café", ".cfg", "[d]"].entries()) {
    expect(matchDirectories(entries, query)).toEqual([entries[i]]);
  }
});

it("looks up only the parent and treats the last segment as the filter", () => {
  const base = "/home/dev";
  expect(directoryQuery(base, "dsf")).toEqual({parent:base, query:"dsf"});
  expect(directoryQuery(base, "/srv/apps/desk")).toEqual({parent:"/srv/apps", query:"desk"});
  expect(directoryQuery(base, "../ops/a")).toEqual({parent:"/home/ops",query:"a"});
  expect(directoryQuery(base, "My App/src/")).toEqual({parent:"/home/dev/My App/src", query:""});
  expect(directoryQuery(base, "~/code/app")).toEqual({parent:"~/code",query:"app"});
  expect(directoryQuery(base, "..")).toEqual({parent:"/home", query:""});
  expect(directoryQuery(base, "/")).toEqual({parent:"/",query:""});
  expect(directoryPath("/", "../../a//./foo")).toBe("/a/foo");
  expect(directoryPath("~", "../foo")).toBe("~/../foo");
});

it("handles Explorer copies and complete share roots without trying to list the server", () => {
  const base = "C:/data";
  expect(directoryQuery(base, '"D:\\开发 1\\文档"', true)).toEqual({parent:"D:/开发 1", query:"文档"});
  expect(directoryQuery(base, "\\\\nas\\项目", true)).toEqual({parent:"//nas/项目/", query:""});
  expect(directoryQuery(base, "%userprofile%\\notes", true)).toEqual({parent:"~/", query:"notes"});
  expect(windowsDirectoryInput('"D:\\开发 项目"')).toBe("D:/开发 项目");
  expect(directoryPath("//nas/项目/", "..", true)).toBe("//nas/项目/");
  expect(directoryPath("D:/", "..", true)).toBe("D:/");
  expect(directoryPath("/srv", "%USERPROFILE%\\notes")).toBe("/srv/%USERPROFILE%\\notes");
});

it("compares directory aliases only for Windows local projects", () => {
  expect(sameProjectPath("C:\\Work\\Repo\\", "c:/work/repo", true)).toBe(true);
  expect(sameProjectPath("//nas/Share", "\\\\NAS\\share\\", true)).toBe(true);
  expect(sameProjectPath("D:/Work", "C:/Work", true)).toBe(false);
  expect(sameProjectPath("/projects/A", "/projects/a", false)).toBe(false);
  expect(sameProjectPath("/a/b", "/a\\b", false)).toBe(false);
});

it("keeps drive roots, local Windows paths and remote POSIX paths distinct", () => {
  expect(directoryPath("C:\\Users\\yin", "Desktop", true)).toBe("C:/Users/yin/Desktop");
  expect(directoryPath("C:/", "../../docs", true)).toBe("C:/docs");
  expect(directoryPath("//server/share/folder", "../..", true)).toBe("//server/share/");
  expect(directoryQuery("C:/code", "D:\\项目 1\\notes", true)).toEqual({ parent: "D:/项目 1", query: "notes" });
  expect(directoryPath("/home", "a\\b")).toBe("/home/a\\b");
});
