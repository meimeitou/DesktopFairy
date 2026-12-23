import { useContext, useSyncExternalStore } from "react";
import { terminalOutcome } from "../../../shared/diagnosisProgress";
import { Check, ChevronDown, ChevronRight, LocateFixed, X } from "lucide-react";
import type { ChatMsg } from "../../../shared/chatMessages";
import { findBlock, locateBlock, subscribeBlockLinks, TerminalTopicContext } from "../../../shared/terminalBlockNavigation";

function compactCommand(command: string) {
  if (/(?:pass(?:word|wd|phrase)|secret|token|(?:api|access)[_-]?key|authorization|bearer|cookie|PRIVATE KEY|(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{8,}|:\/\/[^/\s]+@|(?:^|\s)(?:--?pass|-p|-u)\S*)/i.test(command))
    return "命令详情已隐藏";
  return command.replace(/\s+/g, " ").trim().slice(0, 240) || "终端命令";
}

export default function TerminalLocateButton({ msg, command, label, expanded, toggle }: {
  msg: ChatMsg; command: string; label: string; expanded: boolean; toggle: () => void;
}) {
  const topic = useContext(TerminalTopicContext);
  const link = useSyncExternalStore(subscribeBlockLinks, () => {
    if (!topic?.terminalTabId || !msg.toolCallId || !msg.toolRequestId) return;
    const found = findBlock({ topicId: topic.id, requestId: msg.toolRequestId, toolCallId: msg.toolCallId });
    if (found?.tabId === topic.terminalTabId) return found;
  }, () => undefined);
  const outcome = msg.terminalFact && terminalOutcome(msg.terminalFact);
  const locate = link ? () => locateBlock(link, "terminal") : undefined;
  const target = link?.outputOnly ? "定位输出" : "定位终端";
  const action = expanded ? "收起详情" : "展开详情";
  const Arrow = expanded ? ChevronDown : ChevronRight;
  const text = compactCommand(command);
  const result = outcome?.success ? outcome.duration || "成功" : outcome?.status ?? label;
  const details = outcome?.duration && !outcome.success ? result + " · " + outcome.duration : result;
  return <>
    {outcome?.success ? <Check size={15} aria-label="成功"/> : outcome?.failed ? <X size={15} aria-hidden/> : null}
    <button type="button" className="agent-terminal-command" aria-label={text + "，" + (link ? target : action)}
      aria-expanded={link ? undefined : expanded} onClick={locate ?? toggle}>{text}</button>
    <span className="agent-terminal-result" title={details}>{result}</span>
    {locate && <button type="button" className="agent-terminal-locate" aria-label={target} title={target}
      onClick={locate}><LocateFixed size={15}/></button>}
    <button type="button" aria-expanded={expanded} aria-label={action} title={action}
      className="agent-terminal-toggle" onClick={toggle}><Arrow size={15}/></button>
  </>;
}
