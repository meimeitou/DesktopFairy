const { decode, encode, publish } = require("./sftpEditorService.cjs");
const { parse, validate } = require("./ai/remoteFileSuggestion.cjs");

it.each(["", "\ufeff", "文\n字", "\ufeff文\r\n字\r\n", "abc\n\n"])("round trips %j byte for byte", (text) => {
  const bytes = Buffer.from(text);
  const base = decode(bytes);
  expect(encode(base, base.text)).toEqual(bytes);
});
it("bounds bytes and refuses ambiguous encodings and line endings", () => {
  expect(() => decode(Buffer.from([0xff]))).toThrow();
  expect(() => decode(Buffer.from("abc\0"))).toThrow();
  expect(() => decode(Buffer.alloc(1024 * 1024 + 1))).toThrow();
  const mixed = decode(Buffer.from("a\r\nb\n"));
  expect(mixed.readOnly).toBe(true);
  expect(() => encode(mixed, "b")).toThrow();
  expect(() => encode({}, "汉".repeat(350000))).toThrow();
  expect(() => encode({}, "\ud800")).toThrow();
});

function remote({ change, deny, symlink, rename } = {}) {
  const file = "/a.txt";
  const data = new Map([[file, Buffer.from("original")]]);
  const attrs = { mode: 0o640, uid: 11, gid: 20 };
  const doc = { file, base: { ...decode(data.get(file)), ...attrs } };
  const call = async (method, f, ...args) => {
    switch (method) {
      case "lstat":
      case "fstat":
        return {
          ...attrs,
          uid: deny && f !== file ? 99 : 11,
          size: data.get(f).length,
          mtime: 20,
          isFile: () => !symlink,
        };
      case "realpath":
        return f;
      case "open":
        if (args[0] === "wx") {
          expect(args[1]).toBe(0o600);
          data.set(f, Buffer.alloc(0));
        }
        return f;
      case "read":
        return data.get(f).copy(args[0], args[1], args[3], args[3] + args[2]);
      case "write":
        data.set(f, Buffer.concat([data.get(f), args[0].subarray(args[1], args[1] + args[2])]));
        if (change) data.set(file, Buffer.from("external"));
        return;
      case "close":
      case "fchmod":
        return;
      case "fchown":
        throw Error("denied");
      case "unlink":
        data.delete(f);
        return;
      case "ext_openssh_rename":
        if (rename) throw Error("unsupported");
        data.set(file, data.get(f));
        data.delete(f);
        return;
      default:
        throw Error("unexpected " + method);
    }
  };
  return {
    save: (s = "next") => publish(call, doc, s, () => {}),
    content: () => data.get(file).toString(),
    data,
  };
}
it("rechecks after staging and preserves a simultaneous edit", async () => {
  const r = remote({ change: true });
  expect((await r.save()).conflict.text).toBe("external");
  expect(r.content()).toBe("external");
  expect(r.data.size).toBe(1);
});
it.each([{ deny: true }, { symlink: true }, { rename: true }])(
  "fails closed and cleans temporary files %j",
  async (opts) => {
    const r = remote(opts);
    await expect(r.save()).rejects.toThrow();
    expect(r.content()).toBe("original");
    expect(r.data.size).toBe(1);
  },
);
it.each(["", "你".repeat(42000)])("saves complete empty and multi-block files", async (s) => {
  const r = remote();
  expect((await r.save(s)).saved.text).toBe(s);
  expect(r.content()).toBe(s);
  expect(r.data.size).toBe(1);
});
it("rejects sensitive inputs, oversized selections and malformed model responses", () => {
  expect(() => validate("/a/.env.production", "ok")).toThrow();
  expect(() => validate("/a.txt", "API_KEY=example")).toThrow();
  expect(() => validate("/a.txt", "你".repeat(11000))).toThrow();
  expect(() => parse("garbage")).toThrow();
  expect(() => parse('{"kind":"edit"}')).toThrow();
  expect(parse('{"kind":"edit","replacement":""}').replacement).toBe("");
  expect(parse('{"kind":"clarify","question":"which?"}').question).toBe("which?");
});
