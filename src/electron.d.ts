export {};

import type { ChatAttachment } from "./shared/chatAttachments";
import type { SpeechBubblePayload } from "./shared/speechBubble";
import type { McpRuntimeStatus, McpServerLogEntry } from "./shared/mcpServer";

declare global {
  interface Window {
    electronAPI: {
      invoke: {
        (channel: "mcp:servers:instructions", payload: { id: string }): Promise<string>;
        (channel: "ai:stream_open", payload: import("./services/aiTransport/IpcChatTransport").AgentStreamOpenPayload): Promise<import("./services/aiTransport/IpcChatTransport").AgentStreamOpenResult>;
        (channel: string, ...args: unknown[]): Promise<unknown>;
      };
      windowGetSize: () => Promise<{ width: number; height: number } | null>;
      windowSetSize: (width: number, height: number) => Promise<void>;
      windowGetPosition: () => Promise<{ x: number; y: number } | null>;
      windowSetPosition: (x: number, y: number) => Promise<void>;
      screenGetCursorPoint: () => Promise<{ x: number; y: number }>;
      getPathForFile: (file: File) => string;
      onChatPrefill: (
        callback: (payload: {
          text?: string;
          autoSend?: boolean;
          attachments?: ChatAttachment[];
        }) => void
      ) => () => void;
      onChatNavigate: (
        callback: (view: "chat" | "settings" | "terminal" | "knowledge") => void
      ) => () => void;
      onSettingsUpdated: (
        callback: (settings: Record<string, unknown>) => void
      ) => () => void;
      onMainWindowLayoutChanged: (callback: () => void) => () => void;
      onMainWindowVisibilityChanged: (callback: (visible: boolean) => void) => () => void;
      onChatWindowFullscreenChanged: (callback: (isFullscreen: boolean) => void) => () => void;
      onChatWindowMaximizedChanged: (callback: (isMaximized: boolean) => void) => () => void;
      getShortcut: () => Promise<string>;
      setShortcut: (shortcut: string) => Promise<boolean>;
      getChatShortcut: () => Promise<string>;
      setChatShortcut: (shortcut: string) => Promise<boolean>;
      loadSettingsFromDisk: () => string | null;
      onLive2DCommand: (callback: (cmd: string) => void) => () => void;
      onLive2DBubble: (
        callback: (payload: SpeechBubblePayload | string) => void
      ) => () => void;
      onSelectionTipText: (
        callback: (payload: { text?: string }) => void
      ) => () => void;
      onSwitchModel: (callback: (modelPath: string) => void) => () => void;
      onChatStreamChunk: (
        callback: (payload: { requestId: string; partId?: string; delta?: string; reasoning?: string; checkpoint?: import('./shared/contextCheckpoint').ContextCheckpoint }) => void
      ) => () => void;
      onChatStreamDone: (
        callback: (payload: {
          requestId: string;
          isCompact?: boolean;
          aborted?: boolean;
          maxTurnsReached?: boolean;
          usage?: { promptTokens?: number; completionTokens?: number };
          tools?: Array<{
            toolCallId: string;
            toolName?: string;
            toolArgs?: string;
            status: string;
            resultPreview?: string;
            message?: string;
          }>;
        }) => void
      ) => () => void;
      onChatStreamError: (
        callback: (payload: { requestId: string; message: string }) => void
      ) => () => void;
      onChatStreamCitations?: (
        callback: (payload: {
          requestId: string;
          citations: Array<{
            baseId: string;
            baseName: string;
            itemId: string;
            sourceName: string;
            text: string;
            kind?: "vector" | "semi_structured";
          }>;
        }) => void
      ) => () => void;
      onKnowledgeUpdated: (callback: () => void) => () => void;
      onChatStreamKnowledgeError?: (
        callback: (payload: {
          requestId: string;
          errors: Array<{
            kind: "vector" | "semi_structured" | "unknown";
            message: string;
          }>;
        }) => void
      ) => () => void;
      onAgentStreamTool: (
        callback: (payload: {
          requestId: string;
          toolCallId?: string;
          toolName: string;
          toolArgs?: string;
          approvalId?: string;
          status:
            | "streaming"
            | "awaiting_approval"
            | "awaiting_input"
            | "running"
            | "done"
            | "error"
            | "denied";
          message?: string;
          resultPreview?: string;
        }) => void
      ) => () => void;
      onMcpStatusChanged: (
        callback: (payload: { serverId: string } & McpRuntimeStatus) => void
      ) => () => void;
      onMcpLog: (
        callback: (payload: { serverId: string } & McpServerLogEntry) => void
      ) => () => void;
      onMcpToolsChanged: (callback: (payload: { serverId: string }) => void) => () => void;
      onAgentInputUpdated?: (callback: (payload: import("./shared/agentInputs").AgentInputSnapshot) => void) => () => void;
      onTerminalContextRequest?: (callback: (payload: {
        id: string;
        tabId: string;
        sessionId: string;
        mode: "recent" | "screen";
      }) => void) => () => void;
      onAgentTaskAuto?: (callback: (payload: { requestId: string }) => void) => () => void;
      onAgentStreamInput?: (callback: (payload: import("./shared/agentInputs").AgentInputEvent) => void) => () => void;
      onAiStreamChunk?: (
        callback: (payload: {
          topicId: string;
          requestId: string;
          chunk: Record<string, unknown>;
        }) => void
      ) => () => void;
      onAiStreamDone?: (
        callback: (payload: {
          topicId: string;
          requestId: string;
          status: string;
        }) => void
      ) => () => void;
      onAiStreamError?: (
        callback: (payload: {
          topicId: string;
          requestId: string;
          message: string;
        }) => void
      ) => () => void;
      onMcpToolProgress: (
        callback: (payload: { callId: string; progress: number }) => void
      ) => () => void;
      onPtyOutput: (
        callback: (payload: { sessionId: string; data: string }) => void
      ) => () => void;
      onPtyExit: (
        callback: (payload: { sessionId: string; exitCode: number }) => void
      ) => () => void;
      onSshOutput: (
        callback: (payload: { sessionId: string; data: string }) => void
      ) => () => void;
      onSshExit: (
        callback: (payload: { sessionId: string; exitCode?: number }) => void
      ) => () => void;
      onBrowserState?: (callback: (state: import("./shared/browser").BrowserState) => void) => () => void;
      onBrowserResume?: (callback: (task: import("./shared/browser").BrowserPausedTask) => void) => () => void;
      onBrowserPaneOpen?: (
        callback: (payload: { url: string; tabId?: string }) => void
      ) => () => void;
      onUpdateStatus?: (
        callback: (status: import("./shared/updateStatus").UpdateStatus) => void
      ) => () => void;
    };
  }

  namespace JSX {
    interface IntrinsicElements {
      webview: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        src?: string;
        partition?: string;
        allowpopups?: string;
      };
    }
  }
}
