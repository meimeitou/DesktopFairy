import { useRef, useState } from "react";
import { Button, Input, Tabs, TabsContent, TabsList, TabsTrigger, warning } from "@cherrystudio/ui";
import { ArrowUpRight, Check, ChevronRight, FolderOpen, LockKeyhole, Package, Search } from "lucide-react";
import type { AppSettings } from "../../../shared/settings";
import { setSettings } from "../../../shared/settingsStore";

type PackageSearch = {
  packages: { name: string; description: string }[];
  source: "catalog" | "npm";
};

const BUILTIN_EXTENSIONS = [
  {
    name: "todo",
    description: "任务列表 · 由智能体的工具配置控制可用范围",
  },
  {
    name: "pi-web-core",
    npmPackage: "pi-web-core",
    description: "网页搜索与读取 · 由 DesktopFairy 的网络工具调用",
  },
  {
    name: "Pi MCP",
    description: "MCP 工具 · 在智能体绑定 MCP 服务后加载",
  },
];

export default function PiExtensionsPanel({ settings }: { settings: AppSettings }) {
  const entries = settings.piExtensions ?? [];
  const [view, setView] = useState("discover");
  const [source, setSource] = useState("");
  const [installing, setInstalling] = useState<string | null>(null);
  const installLock = useRef(false);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchResult, setSearchResult] = useState<PackageSearch | null>(null);
  const [searchFailed, setSearchFailed] = useState(false);
  const installedPackages = new Set(entries.map((entry) => entry.source?.replace(/@[^/@]+$/, "")));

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

  async function search() {
    if (!query.trim() || searching) return;
    setSearching(true);
    setSearchFailed(false);
    setSearchResult(null);
    try {
      setSearchResult(await window.electronAPI.invoke("pi:extensions:search", query) as PackageSearch);
    } catch {
      setSearchFailed(true);
    } finally {
      setSearching(false);
    }
  }

  async function install(packageSource: string) {
    if (!packageSource.trim() || installLock.current) return;
    installLock.current = true;
    setInstalling(packageSource);
    try {
      const entry = await window.electronAPI.invoke("pi:extensions:install", packageSource) as NonNullable<AppSettings["piExtensions"]>[number];
      addEntry(entry);
      if (packageSource === source) setSource("");
    } catch (error) {
      warning(`无法安装 Pi 包：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      installLock.current = false;
      setInstalling(null);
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
    <section aria-label="Pi 扩展">
      <Tabs value={view} onValueChange={setView} variant="line" className="gap-5">
        <TabsList aria-label="Pi 扩展视图" className="w-full border-b border-border">
          <TabsTrigger value="discover" className="gap-2">
            <Search aria-hidden="true" className="size-4" /> 发现扩展
          </TabsTrigger>
          <TabsTrigger value="installed" className="gap-2">
            <Package aria-hidden="true" className="size-4" /> 已安装
            <span className="text-xs tabular-nums text-muted-foreground">{BUILTIN_EXTENSIONS.length + entries.length}</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="discover" className="space-y-5">
          <section aria-labelledby="pi-package-catalog" className="space-y-3 rounded-xl border border-border bg-muted/35 p-4">
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <h2 id="pi-package-catalog" className="text-base font-semibold">Pi 官方扩展目录</h2>
              <Button variant="ghost" size="sm" onClick={() => void window.electronAPI.invoke("selection:open_url", "https://pi.dev/packages")}>
                打开官网 <ArrowUpRight aria-hidden="true" />
              </Button>
            </div>
            <form role="search" className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); void search(); }}>
              <Input type="search" className="min-w-0 flex-1" aria-label="搜索 Pi 扩展"
                placeholder="搜索包名或功能" maxLength={120}
                value={query} onChange={(event) => setQuery(event.target.value)} disabled={searching} />
              <Button type="submit" disabled={searching || !query.trim()} className="shrink-0">
                {searching ? "搜索中…" : "搜索"}
              </Button>
            </form>
            <details className="group border-t border-border pt-2">
              <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded py-1 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                <ChevronRight aria-hidden="true" className="size-4 group-open:rotate-90" />
                手动添加
              </summary>
              <div className="mt-2 space-y-2 pb-1">
                <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); void install(source); }}>
                  <Input className="min-w-0 flex-1" aria-label="Pi 包来源" placeholder="npm:包名@版本 或 Git 仓库地址"
                    value={source} onChange={(event) => setSource(event.target.value)} disabled={installing !== null} />
                  <Button type="submit" variant="outline" className="shrink-0" disabled={installing !== null || !source.trim()}>
                    {installing !== null && installing === source ? "安装中…" : "安装 Pi 包"}
                  </Button>
                </form>
                <Button variant="ghost" size="sm" onClick={() => void addLocal()}>
                  <FolderOpen aria-hidden="true" /> 添加扩展文件或包目录
                </Button>
              </div>
            </details>
          </section>

          {searching && <p role="status" className="text-sm text-muted-foreground">正在搜索 Pi 扩展…</p>}
          {searchFailed && <p role="alert" className="text-sm text-muted-foreground">暂时无法搜索 Pi 扩展，请重试。</p>}
          {searchResult && (
            <div className="space-y-2">
              <p role="status" className="text-sm text-muted-foreground">
                {searchResult.packages.length ? `搜索结果 · ${searchResult.packages.length} 项` : "未找到匹配的扩展，请换个关键词。"}
                {searchResult.source === "npm" && " · 来自 npm 的 Pi 扩展包"}
              </p>
              {searchResult.packages.length > 0 && (
                <ul aria-label="Pi 扩展搜索结果" className="divide-y divide-border border-y border-border">
                  {searchResult.packages.map(({ name, description }) => {
                    const packageSource = `npm:${name}`;
                    const builtIn = BUILTIN_EXTENSIONS.some((entry) => entry.npmPackage === name);
                    const installed = installedPackages.has(packageSource);
                    const status = builtIn ? "已内置" : installed ? "已安装" : null;
                    return (
                      <li key={name} className="flex flex-wrap items-start gap-x-3 gap-y-2 py-3">
                        <div className="min-w-36 flex-1">
                          <p className="font-mono text-sm font-medium break-all">{name}</p>
                          {description && <p className="mt-1 max-w-[65ch] text-xs leading-relaxed break-words text-muted-foreground">{description}</p>}
                        </div>
                        <Button variant={status ? "ghost" : "outline"} size="sm"
                          className={status ? "shrink-0 text-muted-foreground disabled:opacity-100" : "shrink-0"}
                          disabled={Boolean(status) || installing !== null}
                          aria-label={status ? `${name} ${status}` : `安装 ${name}`}
                          onClick={() => void install(packageSource)}>
                          {builtIn && <LockKeyhole aria-hidden="true" />}
                          {installed && !builtIn && <Check aria-hidden="true" />}
                          {status ?? (installing === packageSource ? "安装中…" : "安装")}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </TabsContent>

        <TabsContent value="installed" className="space-y-3">
          <p className="max-w-[65ch] text-sm text-muted-foreground">扩展代码拥有 DesktopFairy 的系统权限，启用自行安装的扩展前请确认来源。</p>
          <ul aria-label="已安装的扩展" className="divide-y divide-border border-y border-border">
            {BUILTIN_EXTENSIONS.map(({ name, description }) => (
              <li key={name} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                <div className="min-w-40 flex-1">
                  <p className="font-mono text-sm font-medium">{name}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{description}</p>
                </div>
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <LockKeyhole aria-hidden="true" className="size-3.5" /> 内置
                </span>
              </li>
            ))}
            {entries.map(({ path, enabled, source: packageSource }) => {
              const name = packageSource?.startsWith("npm:") ? packageSource : path.split("/").pop() || path;
              const location = packageSource?.startsWith("git:") ? packageSource.slice(4) : path;
              return (
                <li key={path} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                  <div className="min-w-40 flex-1">
                    <p className="truncate font-mono text-sm font-medium" title={name}>{name}</p>
                    <p className="mt-1 truncate text-xs text-muted-foreground" title={location}>{location}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={enabled ? "text-xs text-(--animal-success-color)" : "text-xs text-muted-foreground"}>
                      {enabled ? "已启用" : "未启用"}
                    </span>
                    <Button variant="outline" size="sm" onClick={() => toggle(path)}>{enabled ? "停用" : "启用"}</Button>
                    <Button variant="ghost" size="sm" onClick={() => remove(path)}>从列表移除</Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </TabsContent>
      </Tabs>
    </section>
  );
}
