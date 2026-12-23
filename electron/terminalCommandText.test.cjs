const { prepareReference, readCommand } = require("./terminalCommandText.cjs");
describe("跨对话引用预览", () => {
  it("清除终端颜色、凭据和私钥，保留命令块警告", () => {
    const row = {
      command: "echo token=DF_HIDE",
      output: "\x1b[32mOK\x1b[0m\n-----BEGIN OPENSSH PRIVATE KEY-----\nDF_HIDE",
      truncated: true,
    };
    const { text, warnings } = readCommand(
      { commandHistory: new Map([["id", row]]) },
      { commandId: "id", field: "both" },
    );
    const result = prepareReference("password=DF_HIDE", text, warnings);
    expect(JSON.stringify(result)).not.toContain("DF_HIDE");
    expect(result.text).toContain("\nOK\n");
    expect(result.warnings).toEqual(["已遮盖可能的敏感信息", "仅记录了部分命令", "输出仅保留末尾部分"]);
  });
  it("按 UTF-8 字节截断，不切开字符", () => {
    const input = "测".repeat(2730);
    const result = prepareReference("主机", input + "终");
    expect(result.text).toBe(input);
    expect(result.warnings).toEqual(["已截断至 8 KiB"]);
    expect(prepareReference("主机", input + "ab").warnings).toEqual([]);
  });
  it("目录和主机信息脱敏，保留退出码 0，忽略无效时间", () => {
    const result = prepareReference("命令", "输出", [], {
      host: "web\nserver",
      cwd: "/home/password=DF_HIDE",
      exitCode: 0,
      executedAt: Number.MAX_SAFE_INTEGER,
    });
    expect(result.context).toMatchObject({ host: "web server", exitCode: 0 });
    expect(result.context.executedAt).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("DF_HIDE");
    expect(result.warnings).toContain("已遮盖可能的敏感信息");
  });
  it("持久化时仅保留用户消息的合法引用与本轮关联", () => {
    const { normalizeSession } = require("./chatSessionService.cjs");
    const source = { kind: "message", surface: "desktop", topicId: "t", agentId: "a", messageId: "m" };
    const ref = { title: "来源", text: "内容", warnings: [], source };
    const referenceTurn = { requestId: "r", resultMessageId: "result" };
    const message = { id: "x", timestamp: 1, role: "user", content: "继续", referenceTurn };
    const load = (reference, role = "user") =>
      normalizeSession({ messages: [{ ...message, role, reference }] }).messages[0];
    expect(load({ ...ref, sessionId: "extra" }).reference).toEqual(ref);
    expect(load(ref).referenceTurn).toEqual(referenceTurn);
    expect(load(ref, "assistant").reference).toBeUndefined();
    expect(load({ ...ref, text: "测".repeat(3000) }).reference).toBeUndefined();
    expect(load({ ...ref, source: { ...source, messageId: "" } }).reference.source).toBeUndefined();
    expect(load({ ...ref, source: { ...source, surface: "terminal" } }).referenceTurn).toBeUndefined();
  });
  it("拒绝空白或过大的选区", () => {
    for (const invalid of [null, "\x1b[32m  \n", "x".repeat(1024 * 1024 + 1)])
      expect(() => prepareReference("本机", invalid)).toThrow();
  });
});
