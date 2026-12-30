// Both local macOS and SFTP listings use POSIX paths. Keep "~" symbolic until
// the selected host resolves it, never expand it against the renderer's home.
export function directoryPath(base: string, value: string) {
  const path = value.startsWith("/") || /^~(\/|$)/.test(value) ? value : base + "/" + value;
  const home = path.startsWith("~");
  const parts: string[] = [];
  for (const part of (home ? path.slice(1) : path).split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && parts.at(-1) !== ".." && parts.length) parts.pop();
    else if (part !== ".." || home) parts.push(part);
  }
  return (home ? "~" : "") + "/" + parts.join("/");
}

export function directoryQuery(base: string, value: string) {
  const split = value.lastIndexOf("/") + 1;
  const name = value.slice(split);
  if (name === "." || name === ".." || value === "~") {
    return { parent: directoryPath(base, value), query: "" };
  }
  return { parent: split ? directoryPath(base, value.slice(0, split)) : base, query: name };
}

const normalize = (value: string) => value.normalize("NFC").toLowerCase();

// Prefer exact names, then prefixes, contiguous fragments and finally ordered
// initials. The directory service already sorts ties alphabetically.
export function matchDirectories<T extends {name: string}>(entries: T[], text: string): T[] {
  if (!text) return entries;
  const needle = normalize(text);
  const matches: { entry: T; rank: number; gap: number }[] = [];
  for (const entry of entries) {
    const name = normalize(entry.name);
    const start = name.indexOf(needle);
    if (start >= 0) {
      matches.push({entry, rank: name === needle ? 0 : start === 0 ? 1 : 2, gap: start});
      continue;
    }
    let next = 0;
    for (const char of needle) {
      const index = name.indexOf(char, next);
      if (index < 0) { next = -1; break; }
      next = index + char.length;
    }
    if (next >= 0) matches.push({entry, rank: 3, gap: next - needle.length});
  }
  return matches.sort((a,b) => a.rank - b.rank || a.gap - b.gap).map(m => m.entry);
}
