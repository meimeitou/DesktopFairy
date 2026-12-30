import { expect, it } from "vitest";
import { directoryPath, directoryQuery, matchDirectories } from "./directorySearch";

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
