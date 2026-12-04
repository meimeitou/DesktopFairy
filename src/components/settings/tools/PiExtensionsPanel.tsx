import { useRef, useState } from "react";
import { Button, Input, warning } from "@cherrystudio/ui";
import type { AppSettings } from "../../../shared/settings";
import { setSettings } from "../../../shared/settingsStore";

export default function PiExtensionsPanel({ settings }: { settings: AppSettings }) {
  const entries = settings.piExtensions ?? [];
  const [source, setSource] = useState("");
  const [installing, setInstalling] = useState(false);
  const installLock = useRef(false);

  function addEntry(entry: NonNullable<AppSettings["piExtensions"]>[number]) {
    setSettings((current) => {
      const currentEntries = current.piExtensions ?? [];
      if (currentEntries.some(({ path }) => path === entry.path)) return current;
      return { ...current, piExtensions: [...currentEntries, entry] };
    });
  }

  async function addLocal() {
    try {
      const path = await window.electronAPI.invoke("pi:extensions:pick") as string | null;
      if (!path) return;
      addEntry({ path, enabled: false });
    } catch (error) {
      warning(`无法选择 Pi 扩展：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function install() {
    if (!source.trim() || installLock.current) return;
    installLock.current = true;
    setInstalling(true);
    try {
      const entry = await window.electronAPI.invoke("pi:extensions:install", source) as NonNullable<AppSettings["piExtensions"]>[number];
      addEntry(entry);
      setSource("");
    } catch (error) {
      warning(`无法安装 Pi 包：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      installLock.current = false;
      setInstalling(false);
    }
  }

  function toggle(path: string) {
    setSettings((current) => ({
      ...current,
      piExtensions: (current.piExtensions ?? []).map((entry) =>
        entry.path === path ? { ...entry, enabled: !entry.enabled } : entry),
    }));
  }

  function remove(path: string) {
    setSettings((current) => ({
      ...current,
      piExtensions: (current.piExtensions ?? []).filter((entry) => entry.path !== path),
    }));
  }

  return (
    <section aria-label="Pi 扩展" className="flex flex-col gap-3">
      <p className="text-sm">安装后可在下方启用。扩展代码拥有 DesktopFairy 的系统权限，请确认来源。</p>
      <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => { event.preventDefault(); void install(); }}>
        <Input className="min-w-0 flex-1" aria-label="Pi 包来源" placeholder="npm:包名@版本 或 Git 仓库地址"
          value={source} onChange={(event) => setSource(event.target.value)} disabled={installing} />
        <Button type="submit" variant="outline" disabled={installing || !source.trim()}>{installing ? "安装中…" : "安装 Pi 包"}</Button>
      </form>
      <Button variant="outline" className="self-start" onClick={() => void addLocal()}>添加扩展文件或包目录</Button>
      <ul className="flex flex-col gap-2">
        {entries.map(({ path, enabled, source: packageSource }) => (
          <li key={path} className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 break-all text-sm" title={path}>{packageSource || path}</span>
            <Button variant="outline" size="sm" onClick={() => toggle(path)}>{enabled ? "停用" : "启用"}</Button>
            <Button variant="ghost" size="sm" onClick={() => remove(path)}>从列表移除</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
