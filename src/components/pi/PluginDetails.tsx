import MemoryPanel from "./MemoryPanel";
import {
  Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuTrigger, Switch,
} from "@cherrystudio/ui";
import { Ellipsis, LockKeyhole, Trash2 } from "lucide-react";
import { MEMORY_PATH, type Plugin } from "../../shared/piPlugins";
import { PluginIdentity, PluginInfo, TrustNotice } from "./PluginDialogs";

export default function PluginDetails({ plugin, toggle, remove, visible }: {
  plugin: Plugin; toggle: () => void; remove: () => void; visible: boolean;
}) {
  if (plugin.path === MEMORY_PATH) return <MemoryPanel plugin={plugin} toggle={toggle} visible={visible}/>;
  return <section className="pi-detail" aria-label="插件详情">
    <PluginIdentity plugin={plugin}>
      {plugin.builtin ? <span className="pi-lock"><LockKeyhole size={14}/>内置</span> : <>
        <span className="pi-state" data-on={plugin.enabled}>{plugin.enabled ? "已启用" : "已停用"}</span>
        <Switch checked={plugin.enabled} aria-label={plugin.enabled ? "停用插件" : "启用插件"} onCheckedChange={toggle} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" aria-label="插件操作"><Ellipsis size={17}/></Button></DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={remove}><Trash2 size={15}/>从列表移除</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenu>
      </>}
    </PluginIdentity>
    <p>{plugin.description}</p>
    <PluginInfo plugin={plugin}/>
    {plugin.builtin ? <div className="pi-notice">随 DesktopFairy 提供，无法单独移除。</div> : <>
      <TrustNotice />
      <Button variant="ghost" className="pi-remove" onClick={remove}><Trash2 size={15}/>从列表移除</Button>
    </>}
  </section>;
}
