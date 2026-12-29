import { useState } from "react";
import { createPortal } from "react-dom";
import {
  Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuSeparator,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger, Switch,
} from "@cherrystudio/ui";
import {
  Archive, ArrowUpRight, BookOpenText, Check, ChevronDown, Ellipsis, FileCode2, HardDrive, History,
  Info, Languages, Layers, ListChecks, ListFilter, NotebookPen, PencilLine, Plus, Search, SearchX, Settings2, ShieldCheck,
  SquareTerminal, Trash2, Undo2, Unplug,
} from "lucide-react";
import { matchesScope, memoryAction, useMemory, type Memory, type MemoryData, type Scope } from "../../shared/piMemory";
import type { Plugin } from "../../shared/piPlugins";
import { scopeInfo, scopes, targets } from "./memoryScopes";
import MemoryDialog, { MemoryMatches, ScopeBadge, type MemoryMode } from "./MemoryDialog";
import { PluginIdentity } from "./PluginDialogs";

function dateLabel(time: number) {
  const date = new Date(time);
  const today = new Date();
  const day = date.toDateString();
  const clock = date.toTimeString().slice(0, 5);
  if (day === today.toDateString()) return "今天 " + clock;
  today.setDate(today.getDate() - 1);
  if (day === today.toDateString()) return "昨天 " + clock;
  return date.toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
}

function MemoryInfo() {
  return <>
    <p>让不同智能体跨对话使用同一份记忆，也支持终端里的主机对话。</p>
    <dl className="pi-meta">
      <div><dt>插件来源</dt><dd>npm · pi-memory</dd></div>
      <div><dt>版本</dt><dd>0.4.2</dd></div>
      <div><dt>安装方式</dt><dd>默认安装，可随时停用</dd></div>
      <div><dt>记忆位置</dt><dd>本机 · Markdown</dd></div>
      <div><dt>适用场景</dt><dd>本地对话、终端主机对话</dd></div>
    </dl>
    <div className="mNote"><ShieldCheck size={16}/>记忆保存在本机。被引用的内容会发送给当前模型，请勿记录密码、令牌或私钥。</div>
    <button className="mDoc" onClick={() => window.electronAPI.invoke("selection:open_url", "https://github.com/jayzeng/pi-memory")}>
      查看插件文档 <ArrowUpRight size={14}/>
    </button>
  </>;
}

function Policy({ data, enabled, read }: { data: MemoryData; enabled: boolean; read: (item: Memory) => void }) {
  const [agent, setAgent] = useState(data.agents[0]?.id || "");
  const [host, setHost] = useState("");
  const [project, setProject] = useState("");
  const { policy } = data;
  const update = (key: keyof typeof policy, setting: string | boolean) => memoryAction("policy", { key, setting });
  const matches = enabled ? data.items.filter(i => matchesScope(i, agent, host, project, policy.allowGlobal)) : [];
  return <div className="memoryPolicy">
    <div className="mSetting">
      <div className="grow"><b>本地对话默认保存到</b><small>可在保存时调整单条记忆的范围。</small></div>
      <select className="mSelect" aria-label="本地默认范围" value={policy.localDefault} onChange={e => update("localDefault", e.target.value)}>
        <option value="global">全局共享</option><option value="agent">当前智能体</option>
      </select>
    </div>
    <div className="mSetting">
      <div className="grow"><b>主机对话默认保存到</b><small>按主机身份隔离，重新连接后仍可使用。</small></div>
      <select className="mSelect" aria-label="主机默认范围" value={policy.hostDefault} onChange={e => update("hostDefault", e.target.value)}>
        <option value="host">当前主机</option><option value="agent">当前智能体</option><option value="global">全局共享</option>
      </select>
    </div>
    <div className="mSetting">
      <div className="grow"><b>主机对话读取全局记忆</b><small>关闭后，全局记忆仅供本地对话使用。</small></div>
      <Switch aria-label="主机对话读取全局记忆" checked={policy.allowGlobal} onCheckedChange={v => update("allowGlobal", v)}/>
    </div>
    <div className="mSetting">
      <div className="grow"><b>保存前先确认</b><small>主机对话扩大共享范围时始终需要确认。</small></div>
      <Switch aria-label="保存前先确认" checked={policy.confirm} onCheckedChange={v => update("confirm", v)}/>
    </div>
    <div id="scopePreview">
      <div className="previewHeading"><ListChecks size={18}/><h3>可用记忆预览</h3><span>{matches.length} 条可用</span></div>
      <div className="picks">
        <label><small>智能体</small><select className="mSelect" value={agent} onChange={e => setAgent(e.target.value)}>
          {data.agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <label><small>对话环境</small><select className="mSelect" value={host} onChange={e => setHost(e.target.value)}>
          <option value="">本地对话</option>{data.hosts.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}</select></label>
        <label><small>绑定项目</small><select className="mSelect" value={project} onChange={e => setProject(e.target.value)}>
          <option value="">未绑定</option>{data.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      </div>
      <MemoryMatches items={matches} read={read} empty={enabled ? "当前组合没有可用记忆" : "共享记忆已停用"}/>
      <small className="previewHint">预览仅用于核对可见范围。实际对话按需引用，记忆不会自动变成终端命令。</small>
    </div>
  </div>;
}

type Filter = { scope?: Scope; target?: string; name: string };
const all: Filter = { name: "全部范围" };
function ScopeFilter({ data, filter, change }: { data: MemoryData; filter: Filter; change: (value: Filter) => void }) {
  return <DropdownMenu>
    <DropdownMenuTrigger asChild><Button variant="outline"><ListFilter size={16}/><span className="mFilter">{filter.name}</span><ChevronDown size={13}/></Button></DropdownMenuTrigger>
    <DropdownMenuPortal><DropdownMenuContent align="start" collisionPadding={8}>
      <DropdownMenuItem onSelect={() => change(all)}>{filter.scope ? <Layers size={15}/> : <Check size={15}/>}全部范围</DropdownMenuItem>
      {scopes.map(scope => {
        const { icon: Icon, name } = scopeInfo[scope];
        const choices = targets(data, scope);
        const label = <>{filter.scope === scope ? <Check size={15}/> : <Icon size={15}/>}{name}</>;
        const pick = () => change({ scope, name });
        if (!choices.length) return <DropdownMenuItem key={scope} onSelect={pick}>{label}</DropdownMenuItem>;
        return <DropdownMenuSub key={scope}>
          <DropdownMenuSubTrigger>{label}</DropdownMenuSubTrigger>
          <DropdownMenuPortal><DropdownMenuSubContent collisionPadding={8}>
            <DropdownMenuItem onSelect={pick}><Layers size={15}/>{name.replace("指定", "全部")}</DropdownMenuItem>
            <DropdownMenuSeparator/>
            {choices.map(t => <DropdownMenuItem key={t.id} onSelect={() => change({ scope, target: t.id, name: t.name })}>
              {filter.target === t.id ? <Check size={15}/> : <Icon size={15}/>}{t.name}
            </DropdownMenuItem>)}
          </DropdownMenuSubContent></DropdownMenuPortal>
        </DropdownMenuSub>;
      })}
    </DropdownMenuContent></DropdownMenuPortal>
  </DropdownMenu>;
}

type Open = (mode: MemoryMode, item?: Memory) => void;
function Library({ data, trash, open, visible }: { data: MemoryData; trash: boolean; open: Open; visible: boolean }) {
  const [query, search] = useState("");
  const [filter, change] = useState(all);
  const [menu, setMenu] = useState<{ item: Memory; x: number; y: number }>();
  const needle = query.trim().toLowerCase();
  const shown = data.items.filter(i => i.removed === trash && (!filter.scope || i.scope === filter.scope) &&
    (!filter.target || i.target === filter.target) && [i.text, i.label, i.from, scopeInfo[i.scope].name].join(" ").toLowerCase().includes(needle));
  const filtered = needle || filter.scope;
  const restore = (item: Memory) => memoryAction("restore", { id: item.id });
  return <>
    <div className="memTools">
      <label className="search"><Search size={16}/><input type="search" placeholder="搜索记忆内容或来源" aria-label="搜索记忆"
        value={query} onChange={e => search(e.target.value)}/></label>
      <ScopeFilter data={data} filter={filter} change={change}/>
      {!trash && <Button className="addMem" onClick={() => open("edit")}><Plus size={15}/>新增记忆</Button>}
    </div>
    {trash && <div className="mNote"><Undo2 size={15}/>已删除的记忆不会参与对话。恢复后，原来的作用范围也会保留。</div>}
    <div id="mRows">
      {shown.map(item => {
        const { color, icon } = scopeInfo[item.scope];
        const Glyph = item.scope === "host" ? SquareTerminal : item.scope === "project" ? FileCode2 :
          /中文|英文|语言|翻译/.test(item.text) ? Languages : /周报|笔记|写作/.test(item.text) ? NotebookPen : icon;
        return <div className="mItem" key={item.id} onContextMenu={e => {
          e.preventDefault(); setMenu({ item, x: e.clientX, y: e.clientY });
        }}>
          <button className="mOpen" onClick={() => open("read", item)}>
            <span className={"mGlyph " + color}><Glyph size={18}/></span>
            <span className="grow"><span className="mText">{item.text}</span><span className="mSub">
              <ScopeBadge item={item}/><small>{trash && "删除于 "}{dateLabel(item.updated)}</small>
            </span></span>
          </button>
          {trash ? <Button variant="ghost" className="restore" onClick={() => restore(item)}><Undo2 size={15}/>恢复</Button> : <>
            <button className="i" aria-label="编辑记忆" onClick={() => open("edit", item)}><PencilLine size={16}/></button>
            <button className="i mDelete" aria-label="删除记忆" onClick={() => open("delete", item)}><Trash2 size={16}/></button>
          </>}
        </div>;
      })}
      {!shown.length && <div className="pi-empty">
        {trash && !filtered ? <Archive size={34}/> : <SearchX size={34}/>}
        <strong>{filtered ? "没有找到匹配的记忆" : trash ? "回收站是空的" : "还没有记忆"}</strong>
        {filtered ? <Button variant="outline" onClick={() => { search(""); change(all); }}>清除筛选</Button> :
          trash ? "已删除的记忆会出现在这里。" : <Button variant="outline" onClick={() => open("edit")}><Plus size={15}/>新增记忆</Button>}
      </div>}
    </div>
    <div className="mFoot"><HardDrive size={14}/>保存在本机<span>共 {shown.length} 条记忆</span></div>
    {visible && menu && createPortal(<DropdownMenu open onOpenChange={v => { if (!v) setMenu(undefined); }}>
      <DropdownMenuTrigger style={{ position: "fixed", left: menu.x, top: menu.y, width: 1, height: 1, pointerEvents: "none" }}/>
      <DropdownMenuPortal><DropdownMenuContent align="start" collisionPadding={8}>
        {trash ? <DropdownMenuItem onSelect={() => restore(menu.item)}><Undo2 size={15}/>恢复记忆</DropdownMenuItem> : <>
          <DropdownMenuItem onSelect={() => open("read", menu.item)}><BookOpenText size={15}/>查看详情</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => open("edit", menu.item)}><PencilLine size={15}/>编辑记忆</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => open("delete", menu.item)}><Trash2 size={15}/>删除记忆</DropdownMenuItem>
        </>}
      </DropdownMenuContent></DropdownMenuPortal>
    </DropdownMenu>, document.body)}
  </>;
}

const tabs = ["记忆库", "作用范围", "回收站", "插件信息"];
export default function MemoryPanel({ plugin, toggle, visible }: { plugin: Plugin; toggle: () => void; visible: boolean }) {
  const data = useMemory(visible);
  const [tab, setTab] = useState(0);
  const [dialog, setDialog] = useState<{ mode: MemoryMode; item?: Memory }>();
  const open: Open = (mode, item) => setDialog({ mode, item });
  const count = data?.items.filter(i => !i.removed).length ?? 0;
  const removed = (data?.items.length ?? 0) - count;
  return <section className="pi-detail memoryView" aria-label="共享记忆">
    <PluginIdentity plugin={plugin}>
      <span className="pi-state" data-on={plugin.enabled}>{plugin.enabled ? "已启用" : "已停用"}</span>
      <Switch checked={plugin.enabled} aria-label="启用共享记忆" onCheckedChange={toggle}/>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" aria-label="插件操作"><Ellipsis size={17}/></Button></DropdownMenuTrigger>
        <DropdownMenuPortal><DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setTab(1)}><Settings2 size={15}/>作用范围</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setTab(3)}><Info size={15}/>插件信息</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setTab(2)}><History size={15}/>回收站</DropdownMenuItem>
        </DropdownMenuContent></DropdownMenuPortal>
      </DropdownMenu>
    </PluginIdentity>
    <div className="pi-tabs memTabs" role="tablist" aria-label="记忆管理">{tabs.map((name, index) =>
      <button role="tab" key={name} aria-selected={tab === index} onClick={() => setTab(index)}>{name}
        {index === 0 && <span>{count}</span>}{index === 2 && removed > 0 && <span>{removed}</span>}
      </button>)}</div>
    {!plugin.enabled && <div className="mNote"><Unplug size={16}/>已停用，记忆仍可管理。新对话和后续消息都不会读取或写入记忆。</div>}
    <div id="memBody">{data && (tab === 3 ? <MemoryInfo/> : tab === 1 ?
      <Policy data={data} enabled={plugin.enabled} read={item => open("read", item)}/> :
      <Library key={tab} data={data} trash={tab === 2} open={open} visible={visible}/>)}</div>
    {dialog && visible && <MemoryDialog {...dialog} close={() => setDialog(undefined)}/>}
  </section>;
}
