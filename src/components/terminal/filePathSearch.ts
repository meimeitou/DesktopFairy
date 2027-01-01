import type { LocalEntry } from "../../shared/terminalToolsSidebar";
import type { Folder } from "../../shared/sftp";

type Entry = LocalEntry | Folder["entries"][number];
export type Listing = { folder: string; entries: Entry[] };
export type Match = { name: string; path: string; directory: boolean };

const join = (folder: string, name: string) => folder.replace(/\/+$/, "") + "/" + name;

export function pathQuery(value: string, folder: string, local: boolean, windows = false) {
  if (value === folder || !value) return { parent: folder, query: "" };
  if (local && windows) {
    const absolute = /^(?:[a-z]:[\\/]|[\\/]{2}|~[\\/])/i.test(value);
    const path = value.replaceAll("/", "\\");
    const split = path.lastIndexOf("\\");
    if (split < 0) return { parent: folder, query: value };
    const dir = path.slice(0, split) || "\\";
    const root = /^[a-z]:$/i.test(dir) ? dir + "\\" : dir;
    return {
      parent: absolute ? root : folder.replace(/[\\/]+$/, "") + "\\" + dir,
      query: path.slice(split + 1),
    };
  }
  const slash = value.lastIndexOf("/");
  if (slash < 0) return { parent: folder, query: value };
  const dir = value.slice(0, slash) || "/";
  const absolute = dir.startsWith("/") || (local && value.startsWith("~/"));
  return { parent: absolute ? dir : join(folder, dir), query: value.slice(slash + 1) };
}

export function pathMatches(listing: Listing, query: string, hidden: boolean, directoriesOnly: boolean) {
  const needle = query.toLowerCase();
  const matches: Match[] = [];
  for (const entry of listing.entries) {
    const { name } = entry;
    const directory = "dir" in entry ? entry.dir : entry.directory;
    if ((!directory && directoriesOnly) || (!hidden && name.startsWith("."))) continue;
    if (!name.toLowerCase().includes(needle)) continue;
    matches.push({ name, directory, path: "path" in entry ? entry.path : join(listing.folder, name) });
  }
  const rank = (item: Match) => {
    const name = item.name.toLowerCase();
    return name === needle ? 0 : name.startsWith(needle) ? 1 : 2;
  };
  return matches.sort((a, b) => rank(a) - rank(b) || Number(b.directory) - Number(a.directory)
    || a.name.localeCompare(b.name)).slice(0, 30);
}
