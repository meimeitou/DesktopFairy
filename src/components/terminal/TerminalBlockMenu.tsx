import { BookOpen, Clipboard, Copy, CopyPlus, ListPlus, Locate, MessageSquare, SquareTerminal, Star, Stethoscope } from "lucide-react";
import { chooseReferenceTarget } from "../../shared/conversationReference";
import { useTerminalMenu } from "./useTerminalMenu";
import { useState } from "react";
import { createPortal } from "react-dom";
import { warning } from "@cherrystudio/ui";
import { locateBlock } from "../../shared/terminalBlockNavigation";
import type { TerminalBlocks } from "./terminalBlocks";

const api = window.electronAPI;
type Field = "command" | "output" | "both";
export default function TerminalBlockMenu({ blocks, chosen, toggle, prepare, focusTerminal, favorite }: {
  favorite: (id: string) => void;
  blocks: TerminalBlocks; chosen: boolean; toggle: (id: string) => void;
  prepare: (id: string, explain: boolean) => void; focusTerminal: () => void;
}) {
  const menu = blocks.menu!;
  const { commandId } = menu;
  const { sessionId, tabId } = blocks;
  const row = blocks.history.find(item => item.commandId === commandId);
  const block = blocks.get(commandId);
  const [review, setReview] = useState<{ text: string; warnings: string[]; epoch: number; insert: boolean }>();
  const close = () => blocks.showMenu();
  const ref = useTerminalMenu(menu, close, focusTerminal, !!review);
  async function read(field: Field, insert = false) {
    try {
      const data = await api.invoke("terminal:command:read", { sessionId, tabId, commandId, field });
      if (blocks.menu !== menu) return;
      if (insert || data.warnings.length) setReview({ ...data, insert });
      else { await navigator.clipboard.writeText(data.text); close(); }
    } catch (e) { warning((e as Error).message); }
  }
  async function confirm() {
    if (!review) return;
    try {
      if (review.insert) {
        await api.invoke("terminal:command:insert", { sessionId, tabId, commandId, epoch: review.epoch });
        focusTerminal();
      } else await navigator.clipboard.writeText(review.text);
      close();
    } catch (e) { warning((e as Error).message); }
  }
  const missing = !row || row.commandCompleteness === "missing";
  return createPortal(<div className="terminal-command-bar tc-block-layer">
    <div className="tc-block-menu tc-popover" ref={ref} aria-label="命令操作" role="dialog"
      onContextMenu={e => e.preventDefault()} onMouseDown={e => e.stopPropagation()}>
      {review ? <>
        <strong>{review.insert ? "确认填入 · 不会自动回车" : "复制预览"}</strong>
        <pre>{review.text}</pre>
        {review.warnings.map(w => <p key={w}>{w}</p>)}
        <button onClick={close}>取消</button>
        <button className="tc-cta" disabled={review.insert && !!review.warnings.length} onClick={confirm}>
          {review.insert ? "确认填入" : "复制所示内容"}</button>
      </> : <>
        {row ? <>
          {menu.source !== "history" && <>
            <button disabled={missing} onClick={() => read("command")}><Copy size={15}/>复制命令</button>
            <button disabled={row.commandCompleteness !== "complete"} onClick={() => { close(); favorite(commandId); }}><Star size={15}/>收藏命令</button>
          </>}
          <button onClick={() => read("output")}><Clipboard size={15}/>复制输出</button>
          <button disabled={missing} onClick={() => read("both")}><CopyPlus size={15}/>复制命令及输出</button>
          <hr/>
          <button disabled={row.status === "running"} onClick={() => {
            close();
            chooseReferenceTarget({destination:"desktop", tabId, sessionId, commandId, title:"命令与输出"});
          }}>引用到智能体…</button>
          <button disabled={missing} onClick={() => { close(); prepare(commandId, true); }}><BookOpen size={15}/>解释命令</button>
          <button onClick={() => { close(); prepare(commandId, false); }}><Stethoscope size={15}/>分析输出</button>
          <button onClick={() => { close(); toggle(commandId); }}><ListPlus size={15}/>{chosen ? "移出排障" : "加入排障"}</button>
          {menu.source !== "history" && <>
            <hr/>
            <button disabled={row.commandCompleteness !== "complete" || blocks.state?.activity !== "ready"}
              onClick={() => read("command", true)}><SquareTerminal size={15}/>填入终端</button>
            {row.commandCompleteness !== "complete" && <p>命令记录不完整，无法填入</p>}
          </>}
        </> : <p>{block?.row.status === "running" ? "命令仍在运行" : "记录已过期，仅保留定位"}</p>}
        {block && menu.source === "block" && <button onClick={() => { close(); blocks.reveal(commandId); }}><Locate size={15}/>{block.outputOnly ? "定位输出" : "定位命令"}</button>}
        {block?.link && menu.source !== "multi" && <button onClick={() => { close(); locateBlock(block.link!, "chat"); }}><MessageSquare size={15}/>查看关联对话</button>}
      </>}
    </div>
  </div>, document.body);
}
