import { useEffect, useRef, useState } from "react";
import { Button, warning } from "@cherrystudio/ui";
import { ArrowRight, ArrowUpRight, Check, Compass, LockKeyhole, Package, Plus, Search, SearchX } from "lucide-react";
import { useConfirm } from "../hooks/useConfirm";
import { patchWorkspaceNav } from "../shared/workspaceNav";
import { setSettings, useSettings } from "../shared/settingsStore";
import {
  BUILTIN_PLUGINS, MEMORY_ID, MEMORY_PATH, pluginEntries, catalogPlugin, categories, installedPlugin, packageId, pluginCategory,
  type Plugin, type PluginEntry, type SearchResults,
} from "../shared/piPlugins";
import PluginGlyph from "../components/pi/PluginGlyph";
import PluginDetails from "../components/pi/PluginDetails";
import { PluginDialog, type PluginAction } from "../components/pi/PluginDialogs";
import illustration from "../components/pi/preferences.svg";
import "./PiPluginsPage.css";

const api = window.electronAPI;

function useCatalog(active: boolean) {
  const [result, setResult] = useState<SearchResults>();
  const [term, setTerm] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "failed" | "ready">("idle");
  const lastSearch = useRef(0);

  async function search(query: string) {
    const id = ++lastSearch.current;
    setTerm(query);
    setStatus("loading");
    try {
      const response = await api.invoke("pi:extensions:search", query || "pi") as SearchResults;
      if (lastSearch.current !== id) return;
      setResult(response);
      setStatus("ready");
    } catch {
      if (lastSearch.current === id) setStatus("failed");
    }
  }

  useEffect(() => {
    if (active && !lastSearch.current) void search("");
  }, [active]);
  return { result, term, status, search };
}

interface Props { visible: boolean; active: boolean; showMemory?: boolean }

export default function PiPluginsPage({ visible, active, showMemory }: Props) {
  const piExtensions = pluginEntries(useSettings().piExtensions);
  const [installed, setInstalled] = useState(true);
  const [selected, setSelected] = useState(MEMORY_PATH);
  const [jump, setJump] = useState(0);
  const [action, setAction] = useState<PluginAction | null>(null);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<string>("全部");
  const [installing, setInstalling] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const { confirm, dialog } = useConfirm();
  const { result, term, status, search } = useCatalog(visible && !installed);
  const plugins = [...piExtensions.map(installedPlugin), ...BUILTIN_PLUGINS];
  const needle = query.trim().toLowerCase();
  const matches = (p: Plugin) => [p.name, p.id, p.description].some(value => value.toLowerCase().includes(needle));
  const filtered = plugins.filter(matches);
  const current = filtered.find(p => p.path === selected) ?? filtered[0];

  // A jump from the prompt editor must also work when this tab is already open.
  const [lastRequest, setLastRequest] = useState(showMemory);
  if (showMemory !== lastRequest) {
    setLastRequest(showMemory);
    if (showMemory) {
      setSelected(MEMORY_PATH);
      setInstalled(true);
      setJump(jump + 1);
      setKind("全部");
      setQuery("");
    }
  }
  useEffect(() => {
    if (showMemory) patchWorkspaceNav({ showPiMemory: false });
  }, [showMemory]);

  useEffect(() => {
    if (!active) return;
    function focusSearch(e: KeyboardEvent) {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      if (e.target instanceof Element && e.target.closest('input, textarea, [contenteditable="true"]')) return;
      e.preventDefault();
      input.current?.focus();
    }
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, [active]);

  function openInstalled(path?: string) {
    setQuery("");
    setInstalled(true);
    if (path) setSelected(path);
  }
  function discover() {
    setQuery(term);
    setInstalled(false);
  }
  function edit(update: (entries: PluginEntry[]) => PluginEntry[]) {
    setSettings(previous => ({ ...previous, piExtensions: update(pluginEntries(previous.piExtensions)) }));
  }
  async function submit(source: string, local = false) {
    if (installing || !action) return;
    setAction(null);
    if (action.kind === "enable") {
      edit(entries => entries.map(p => p.path === source ? { ...p, enabled: true } : p));
      return;
    }
    if (source.startsWith("npm:") && packageId(source) === MEMORY_ID) return openInstalled(MEMORY_PATH);
    const existing = piExtensions.find(p => p.path === source || p.source === source)
      ?? (source.startsWith("npm:") && BUILTIN_PLUGINS.find(p => p.id === packageId(source)));
    if (existing) return openInstalled(existing.path);
    setInstalling(source);
    try {
      const entry = local
        ? { path: source, enabled: false }
        : await api.invoke("pi:extensions:install", source) as PluginEntry;
      edit(entries => entries.some(p => p.path === entry.path) ? entries : [...entries, entry]);
      openInstalled(entry.path);
    } catch (error) {
      warning("无法安装插件，" + String(error));
    } finally {
      setInstalling("");
    }
  }
  function toggle() {
    if (current.path === MEMORY_PATH) edit(entries => entries.map(p => p.path === MEMORY_PATH ? { ...p, enabled: !p.enabled } : p));
    else if (!current.enabled) setAction({ kind: "enable", plugin: current });
    else edit(entries => entries.map(p => p.path === current.path ? { ...p, enabled: false } : p));
  }
  async function remove() {
    if (await confirm({
      title: "从列表移除「" + current.name + "」？", okText: "从列表移除",
      content: "移除后将停止加载该插件，本地文件会保留。",
    })) edit(entries => entries.filter(p => p.path !== current.path));
  }

  const catalog = new Map<string, Plugin>();
  if (needle || kind === "记忆") catalog.set(MEMORY_ID, plugins[0]);
  if (status === "ready") {
    for (const pkg of result?.packages ?? []) catalog.set(pkg.name, catalogPlugin(pkg));
  }
  const remoteMatches = new Set(result?.packages.map(pkg => pkg.name));
  for (const plugin of plugins) {
    if (plugin.id !== MEMORY_ID && !catalog.has(plugin.id)) catalog.set(plugin.id, plugin);
  }
  const list = [...catalog.values()].filter(p => (kind === "全部" || kind === pluginCategory(p)) &&
    (matches(p) || (status === "ready" && needle === term.toLowerCase() && remoteMatches.has(p.id))));
  const empty = <div className="pi-empty">
    <SearchX size={36}/><strong>没有找到匹配的插件</strong>
    <span>{installed ? "试试其他关键词，或清除筛选条件。" : "按回车键搜索 Pi 官方目录，或试试其他关键词。"}</span>
    <Button variant="outline" onClick={() => { setQuery(""); setKind("全部"); if (term && !installed) void search(""); }}>清除筛选</Button>
  </div>;

  return <section className="pi-page" aria-label="Pi 插件">
    <div className="pi-view">
      <div className="pi-heading">
        <h1>Pi 插件</h1>
        <Button variant="ghost" onClick={() => void api.invoke("selection:open_url", "https://pi.dev/packages")}>官方目录<ArrowUpRight size={15}/></Button>
        <Button disabled={!!installing} onClick={() => setAction({ kind: "add" })}><Plus size={16}/>{installing ? "安装中…" : "添加插件"}</Button>
      </div>
      <div className="pi-tabs" role="tablist" aria-label="Pi 插件视图">
        <button role="tab" aria-selected={!installed} onClick={discover}><Compass size={16}/>发现插件</button>
        <button role="tab" aria-selected={installed} onClick={() => openInstalled()}><Package size={16}/>已安装 <span>{plugins.length}</span></button>
        <form role="search" onSubmit={e => { e.preventDefault(); if (!installed) { setKind("全部"); void search(query.trim()); } }}>
          <button type="submit" aria-label="搜索"><Search size={16}/></button>
          <input type="search" ref={input} maxLength={120} aria-label="搜索 Pi 插件" value={query}
            placeholder={installed ? "搜索已安装插件" : "搜索插件名称或功能"}
            onChange={e => { setQuery(e.target.value); if (!installed && term && !e.target.value) void search(""); }}/>
          <kbd>{query && !installed ? "↵" : "/"}</kbd>
        </form>
      </div>
      {!installed ? <div className="pi-discover">
        {!needle && kind === "全部" && <div className="pi-highlight">
          <img alt="" src={illustration}/>
          <h2>在不同对话中共享记忆</h2>
          <p>pi-memory 已默认安装，本地对话和终端主机对话都能用。</p>
          <button onClick={() => openInstalled(MEMORY_PATH)}>
            管理记忆<ArrowRight size={15}/>
          </button>
        </div>}
        <div className="pi-categories">
          {categories.map(c => <button key={c} aria-pressed={kind === c} onClick={() => setKind(c)}>{c}</button>)}
          {status === "loading" && <small role="status">正在加载目录…</small>}
          {status === "failed" && <button className="pi-retry" onClick={() => void search(query.trim())}>目录加载失败，重试</button>}
          {status === "ready" && result?.source === "npm" && <small>来自 npm</small>}
        </div>
        <div className="pi-results">
          {list.map(plugin => {
            const found = plugins.find(p => p.id === plugin.id);
            const inspect = () => found ? openInstalled(found.path) : setAction({ kind: "install", plugin });
            return <div key={plugin.id} className="pi-card">
              <button className="pi-name" onClick={inspect} disabled={!found && !!installing}>
                <PluginGlyph id={plugin.id} />
                <span><strong title={plugin.name}>{plugin.name}</strong><small title={plugin.description}>{plugin.description || plugin.id}</small></span>
              </button>
              {found ? <button className="pi-installed" onClick={inspect}>
                {found.builtin ? <><LockKeyhole size={14}/>内置</> : <><Check size={14}/>已安装</>}
              </button> : <Button variant="outline" size="sm" aria-label={"安装 " + plugin.name} disabled={!!installing} onClick={inspect}>
                {installing === plugin.path ? "安装中…" : "安装"}
              </Button>}
            </div>;
          })}
          {!list.length && status !== "loading" && empty}
        </div>
      </div> : current ? <div className="pi-split">
        <div className="pi-items" aria-label="已安装的插件">
          {[false, true].map(builtin => {
            const items = filtered.filter(p => Boolean(p.builtin) === builtin);
            return items.length ? <section key={String(builtin)}>
              <h3>{builtin ? "内置插件" : "我的插件"}</h3>
              {items.map(p => <button key={p.path} aria-pressed={p.path === current.path} onClick={() => setSelected(p.path)}>
                <PluginGlyph id={p.id} size={34}/><span title={p.name}>{p.name}</span>
                {p.builtin ? <LockKeyhole size={14} aria-label="内置"/> : <i data-on={p.enabled} title={p.enabled ? "已启用" : "已停用"}/>}
              </button>)}
            </section> : null;
          })}
        </div>
        <PluginDetails key={current.path + jump} plugin={current} toggle={toggle} remove={remove} visible={visible} />
      </div> : empty}
    </div>
    {visible && action && <PluginDialog action={action} close={() => setAction(null)} submit={submit}/>}
    {dialog}
  </section>;
}
