// "Copy as path" in Explorer wraps the path in double quotes.
export function windowsDirectoryInput(value: string) {
  return value.replace(/^"([^"]+)"$/, "$1").replaceAll("\\", "/").replace(/^%USERPROFILE%(?=\/|$)/i, "~");
}

export function sameProjectPath(left: string, right: string, windows: boolean) {
  if (!windows) return left === right;
  const key = (path: string) => directoryPath("", path, true).toUpperCase();
  return key(left) === key(right);
}

// Keep "~" symbolic until the selected host resolves it. Only local Windows
// paths accept backslashes, which are valid filename characters on SSH hosts.
export function directoryPath(base: string, value: string, windows = false) {
  if (windows) {
    base = base.replaceAll("\\", "/");
    value = windowsDirectoryInput(value);
  }
  const absolute = value.startsWith("/") || /^~(\/|$)/.test(value) || (windows && /^[A-Za-z]:\//.test(value));
  const path = absolute ? value : base + "/" + value;
  const home = path.startsWith("~");
  const root = home ? "~" : windows ? path.match(/^(?:[A-Za-z]:|\/\/[^/]+\/[^/]+)/)?.[0] ?? "" : "";
  const parts: string[] = [];
  for (const part of path.slice(root.length).split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && parts.at(-1) !== ".." && parts.length) parts.pop();
    else if (part !== ".." || home) parts.push(part);
  }
  return root + "/" + parts.join("/");
}

export function directoryQuery(base: string, value: string, windows = false) {
  if (windows) {
    value = windowsDirectoryInput(value);
    // A UNC share is a root. Do not browse the server as a parent folder.
    if (/^\/\/[^/]+\/[^/]+$/.test(value)) {
      return { parent: directoryPath(base, value, true), query: "" };
    }
  }
  const split = value.lastIndexOf("/") + 1;
  const name = value.slice(split);
  if (name === "." || name === ".." || value === "~") {
    return { parent: directoryPath(base, value, windows), query: "" };
  }
  return { parent: split ? directoryPath(base, value.slice(0, split), windows) : base, query: name };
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
