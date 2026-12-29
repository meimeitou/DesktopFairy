import { MemoryHistory } from "./agentTools/MemoryQuestion";
import { memo } from "react";
import type { ChatMsg } from "../../shared/chatMessages";
import AgentToolRenderer from "./agentTools/AgentToolRenderer";

/** Tool history is read-only; pending actions live in AgentInteractionPanel. */
function ToolCallBubble({ msg }: { msg: ChatMsg }) {
  if (msg.toolCallId?.startsWith("df-memory-")) return <MemoryHistory msg={msg}/>;
  return <div className="msg msg-tool"><AgentToolRenderer msg={msg} /></div>;
}

export default memo(ToolCallBubble);
