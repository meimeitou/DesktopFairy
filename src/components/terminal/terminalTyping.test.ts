import { describe, expect, it } from "vitest";
import type { CommandItem } from "../../shared/terminalCommands";
import type { CommandState, CommandSummary } from "../../shared/terminalDiagnosis";
import { assistError, canComplete, correction, draftAfterWrite, evidenceFor, historyMatches, matchSlash, trackInput } from "./terminalTyping";

describe("terminal input assistant", () => {
  it("displays only the actionable part of a terminal IPC error", () => {
    const error = new Error("Error invoking remote method 'terminal:command:suggest': Error: 没有合适的补全建议");
    expect(assistError(error)).toBe("没有合适的补全建议");
    expect(assistError(new Error("终端已变化"))).toBe("终端已变化");
  });

  it("reserves only command prefixes and lets absolute paths through", () => {
    expect(matchSlash("/").map(([mode]) => mode)).toEqual(["ask","cmd","explain","fix","analyze","summary","skill"]);
    expect(matchSlash("/s")).toHaveLength(2);
    for (const path of ["/etc", "/usr", "//", "/cmd/file"]) expect(matchSlash(path)).toHaveLength(0);
  });

  it("only corrects the executable and preserves exact arguments", () => {
    expect(correction('dockre  ps -a --filter "name=a"')?.command).toBe('docker  ps -a --filter "name=a"');
    expect(correction("echo gti")).toBeUndefined();
    expect(correction("git status")).toBeUndefined();
  });

  it("filters sensitive, foreign, failed or duplicated history before taking three", () => {
    const row = (command: string, more = {}) => ({ command, exitCode: 0, ...more }) as CommandItem;
    expect(historyMatches("git ", [
      row("git fetch", { foreign: true }), row("git push", { blocked: true }),
      row("git branch", { global: true }), row("git logs", { exitCode: 1 }),
      row("ls"), row("git status"), row("git status"), row("git log"), row("git show"), row("git diff"),
    ])).toEqual(["git status","git log","git show"]);
  });

  it("allows only simple automatic prefixes and refuses sensitive arguments even on demand", () => {
    expect(canComplete("docker logs", true)).toBe(true);
    expect(canComplete("printf DF", false)).toBe(true);
    for (const s of ["printf DF", "git clone https://example.org", "ls /private", "a=b"]) expect(canComplete(s,true)).toBe(false);
    for (const s of ["docker login", "git --token", "curl -u user", "echo x; ls", "ps | grep"]) expect(canComplete(s,false)).toBe(false);
  });

  it("takes the returned epoch, preserving undo only across unchanged edits", () => {
    const first = { value: "gti", epoch: 3 };
    const same = draftAfterWrite("gti", { epoch: 3, replace: first }, { epoch: 3, changed: false });
    expect(same).toEqual(first);
    const fixed = draftAfterWrite("git", { epoch: 3, replace: same }, { epoch: 9, changed: true });
    expect(fixed).toEqual({ value: "git", epoch: 9, undo: "gti" });
    expect(draftAfterWrite("git", { epoch: 9, replace: fixed }, { epoch: 9, changed: false })).toEqual(fixed);
    const restored = draftAfterWrite("gti", { epoch: 9, replace: fixed, undo: true }, { epoch: 10, changed: true });
    expect(restored.undo).toBeUndefined();
    expect(trackInput(restored, { integrated: true, activity: "editing" } as CommandState, " ")).toEqual({ value: "gti ", epoch: 11 });
    const inserted = draftAfterWrite("ls", { epoch: 1, suggestionId: "id" }, { epoch: 5, changed: true });
    expect(inserted).toEqual({ value: "ls", epoch: 5, undo: "" });
  });

  it("loses trust after navigation, pastes, controls, secrets or unintegrated prompts", () => {
    const ready = { integrated: true, activity: "ready", epoch: 10 } as CommandState;
    const editing = { ...ready, activity: "editing" } as CommandState;
    const first = trackInput(undefined, ready, "g");
    expect(first).toEqual({ value:"g", epoch:11 });
    expect(trackInput(first, editing, "i")).toEqual({ value:"gi", epoch:12 });
    expect(trackInput(undefined, ready, "查看内存")).toEqual({ value:"查看内存", epoch:11 });
    for (const c of ["\x1b[D","\n","\t","git status","\x03"]) expect(trackInput(first,editing,c)).toBeUndefined();
    expect(trackInput({value:"curl --toke",epoch:2},editing,"n")).toBeUndefined();
    expect(trackInput(undefined, editing, "g")).toBeUndefined();
    expect(trackInput(first, { ...ready, activity:"password" }, "g")).toBeUndefined();
    expect(trackInput(undefined, { ...ready, integrated:false }, "g")).toBeUndefined();
  });

  it("uses the most recent failure and bounds summaries in execution order", () => {
    const rows = [0,130,1,2,0,0,0].map((exitCode, n) =>
      ({ commandId: String(n), status:"exited", exitCode }) as CommandSummary);
    expect(evidenceFor("fix", rows)).toEqual([rows[2]]);
    expect(evidenceFor("analyze", rows)).toEqual([rows[0]]);
    expect(evidenceFor("cmd", rows)).toEqual([]);
    expect(evidenceFor("summary", rows).map(r => r.commandId)).toEqual(["5","4","3","2","0"]);
  });
});
