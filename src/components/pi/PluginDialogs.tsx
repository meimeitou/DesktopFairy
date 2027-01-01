import { useState } from "react";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Input, warning } from "@cherrystudio/ui";
import { FolderOpen, Info, PackagePlus, ShieldCheck } from "lucide-react";
import { MEMORY_PATH, type Plugin } from "../../shared/piPlugins";
import PluginGlyph from "./PluginGlyph";

export function PluginIdentity({ plugin, children }: { plugin: Plugin; children?: React.ReactNode }) {
  return <div className="pi-identity">
    <PluginGlyph id={plugin.id} size={56} />
    <div><h2>{plugin.name}</h2><small title={plugin.id}>{plugin.path === MEMORY_PATH ? "pi-memory  ·  默认安装" : plugin.id}</small></div>
    {children}
  </div>;
}

export function PluginInfo({ plugin }: { plugin: Plugin }) {
  return <dl className="pi-meta">
    <div><dt>插件来源</dt><dd>{plugin.source}</dd></div>
    <div><dt>包名或路径</dt><dd>{plugin.path}</dd></div>
    <div><dt>适用范围</dt><dd>{plugin.builtin ? plugin.description : "本地对话"}</dd></div>
  </dl>;
}

export function TrustNotice() {
  return <div className="pi-notice warning"><ShieldCheck size={18} /><span>插件拥有与 DesktopFairy 相同的系统权限。<br />请仅启用你信任的插件。</span></div>;
}

export type PluginAction = { kind: "add" } | { kind: "install" | "enable"; plugin: Plugin };

export function PluginDialog({ action, close, submit }: {
  action: PluginAction;
  close: () => void;
  submit: (source: string, local?: boolean) => void;
}) {
  const [source, setSource] = useState("");
  const [mode, setMode] = useState(0);
  const enable = action.kind === "enable";
  const ready = action.kind !== "add" || !!source.trim();
  const Icon = enable ? ShieldCheck : PackagePlus;
  async function pick(kind?: "directory") {
    try {
      const path = await window.electronAPI.invoke("pi:extensions:pick", kind) as string | null;
      if (path) setSource(path);
    } catch (error) {
      warning(String(error));
    }
  }
  function confirm() {
    if (!ready) return;
    if (action.kind !== "add") return submit(action.plugin.path);
    const value = source.trim();
    submit(mode === 0 && !value.startsWith("npm:") ? "npm:" + value : value, mode === 2);
  }

  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="pi-dialog" style={{ maxWidth: 466 }}>
      <DialogHeader><DialogTitle><span className="pi-dialog-icon"><Icon size={18}/></span>
        {enable ? "启用插件？" : action.kind === "add" ? "添加插件" : "安装插件"}
      </DialogTitle></DialogHeader>
      <div className="pi-dialog-body">
        {action.kind === "add" ? <>
          <div className="iris-segments">{["npm 包", "Git 仓库", "本地文件"].map((label, index) =>
            <button key={label} aria-pressed={mode === index} onClick={() => { setMode(index); setSource(""); }}>{label}</button>
          )}</div>
          {mode === 2 ? <>
            <button className="pi-pick" onClick={() => pick()}><FolderOpen size={21}/>{source || (window.electronAPI.isWindows ? "选择本地文件" : "选择本地文件或文件夹")}</button>
            {window.electronAPI.isWindows && <button className="pi-pick" onClick={() => pick("directory")}>选择插件文件夹</button>}
            <small>支持 .js、.mjs、.ts 文件及本地插件包。</small>
          </> : <>
            <label htmlFor="pi-source">{mode === 0 ? "包名或指定版本" : "仓库地址"}</label>
            <Input id="pi-source" aria-label="Pi 包来源" placeholder={mode === 0 ? "npm:pi-example@1.0.0" : "https://github.com/example/pi-plugin"}
              value={source} onChange={e => setSource(e.target.value)}
              onKeyDown={e => { if (!e.nativeEvent.isComposing && e.key === "Enter") confirm(); }} />
            <small>{mode === 0 ? "可以省略版本号，默认安装最新版本。" : "使用可信的 Git 仓库地址。"}</small>
          </>}
        </> : <>
          <PluginIdentity plugin={action.plugin} />
          {!enable && <p>{action.plugin.description}</p>}
          <PluginInfo plugin={action.plugin} />
        </>}
        {enable ? <TrustNotice /> : <div className="pi-notice"><Info size={16} />请确认来源可信。添加后插件默认停用。</div>}
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={close}>取消</Button>
        <Button disabled={!ready} onClick={confirm}>{enable ? "确认启用" : mode === 2 ? "添加" : "安装"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
