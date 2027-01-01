export {};

import type { ChatAttachment } from "./shared/chatAttachments";
import type { SpeechBubblePayload } from "./shared/speechBubble";
import type { McpRuntimeStatus, McpServerLogEntry } from "./shared/mcpServer";

declare global {
  interface Window {
    electronAPI: {
      readonly isWindows: boolean;
      invoke: {
        (channel: "mcp:servers:instructions", payload: { id: string }): Promise<string>;
        (channel: "ai:stream_open", payload: import("./services/aiTransport/IpcChatTransport").AgentStreamOpenPayload): Promise<import("./services/aiTransport/IpcChatTransport").AgentStreamOpenResult>;
        (channel: "terminal:command:library", payload: {tabId:string; sessionId:string} & Extract<import("./shared/terminalCommands").CommandOperation, {action:"list"}>): Promise<import("./shared/terminalCommands").CommandPage>;
        (channel: "terminal:command:library", payload: {tabId:string; sessionId:string} & import("./shared/terminalCommands").CommandOperation): Promise<import("./shared/terminalCommands").CommandPage | void>;
        (channel: "chat:reference:prepare", payload: { host?: string; verification?: string; title: string; text?: string; tabId?: string; sessionId?: string; commandId?: string }): Promise<import("./shared/conversationReference").ReferenceContent>;
        (channel: "terminal:command:read", payload: import("./shared/terminalDiagnosis").CommandRef & { field: "command" | "output" | "both" }): Promise<{ text: string; warnings: string[]; epoch: number }>;
        (channel: "terminal:diagnosis:generate", payload: Record<string, unknown>): Promise<import("./shared/terminalDiagnosis").Generation>;
        (channel: "terminal:diagnosis:case", payload: Record<string, unknown>): Promise<import("./shared/terminalDiagnosis").CaseData | null>;
        (channel: "terminal:diagnosis:plan", payload: Record<string, unknown>): Promise<import("./shared/terminalDiagnosis").Plan>;
        (channel: "terminal:diagnosis:report", payload: Record<string, unknown>): Promise<import("./shared/terminalDiagnosis").Report>;
        (channel: "terminal:command:service", payload: { tabId: string; sessionId: string; commandId: string; action: "inspect" | "verify" | "stop"; port?: number }): Promise<import("./shared/terminalDiagnosis").DevService | undefined>;
        (channel: "terminal:command:edit", payload: { tabId: string; sessionId: string; epoch: number; before: string; after: string; suggestionId?: string }): Promise<import("./shared/terminalDiagnosis").DraftWriteResult>;
        (channel: "terminal:command:insert", payload: Record<string, unknown>): Promise<import("./shared/terminalDiagnosis").DraftWriteResult>;
        (channel: "terminal:command:incident" | "terminal:command:suggest_cancel", payload: Record<string, unknown>): Promise<void>;
        (channel: "terminal:diagnosis:stage" | "terminal:diagnosis:prepare", payload: Record<string, unknown>): Promise<import("./shared/terminalDiagnosis").DiagnosisPreviewData>;
        (channel: "terminal:diagnosis:verification", payload: Record<string, unknown>): Promise<import("./shared/terminalDiagnosis").Verification>;
        (channel: "terminal:command:suggest", payload: Record<string, unknown> & { preview: true }): Promise<import("./shared/terminalDiagnosis").SuggestionContext>;
        (channel: "terminal:command:suggest", payload: Record<string, unknown>): Promise<import("./shared/terminalDiagnosis").Suggestion>;
        (channel: "terminal:local-files:list", payload: { tabId: string; sessionId: string; dir?: string }): Promise<import("./shared/terminalToolsSidebar").LocalFolder>;
        (channel: "terminal:local-files:reveal", payload: { tabId: string; sessionId: string; path: string }): Promise<void>;
        (channel: "sftp:reveal", payload: {sessionId:string; tabId:string; id:string; grant?:string}): Promise<void>;
        (channel: "sftp:access", payload: {sessionId:string; tabId:string; action:"start"|"password"|"stop"; grant?:string; password?:string}): Promise<{grant?:string;challenge?:string;error?:string}>;
        (channel: "ssh:resources", payload: {tabId:string; sessionId:string; pause:true}): Promise<void>;
        (channel: "ssh:resources", payload: {tabId:string; sessionId:string}): Promise<import("./shared/sshResources").ResourceResult>;
        (channel: "ssh:forward", payload: import("./shared/sshForward").ForwardRequest): Promise<import("./shared/sshForward").ForwardSnapshot | {error:string}>;
        (channel: string, ...args: unknown[]): Promise<unknown>;
      };
      windowGetSize: () => Promise<{ width: number; height: number } | null>;
      windowSetSize: (width: number, height: number) => Promise<void>;
      windowGetPosition: () => Promise<{ x: number; y: number } | null>;
      windowSetPosition: (x: number, y: number) => Promise<void>;
      screenGetCursorPoint: () => Promise<{ x: number; y: number }>;
      selectSftpFiles: (target:{tabId:string;sessionId:string;grant?:string;directory?:boolean},files?:File[]) => Promise<import("./shared/sftp").PickFiles|undefined>;
      onSshForwardChanged: (callback:(event:import("./shared/sshForward").ForwardSnapshot)=>void, sessionId: string) => () => void;
      onSftpRevoked: (callback:(event:{sessionId:string;grant:string;reason?:string})=>void, sessionId: string) => () => void;
      onSftpProgress: (callback:(event:{sessionId:string;jobs:import("./shared/sftp").Job[]})=>void, sessionId: string) => () => void;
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
      onPiMemoryUpdated: (callback: () => void) => () => void;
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
      onDiagnosisUpdated?: (callback: (payload: import("./shared/terminalDiagnosis").Target & { revision: number }) => void) => () => void;
      onTerminalCommandChanged?: (callback: (payload: import("./shared/terminalDiagnosis").CommandState) => void, sessionId: string) => () => void;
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
        callback: (payload: import("./shared/terminalDiagnosis").TerminalOutput) => void,
        tabId: string
      ) => () => void;
      onPtyExit: (
        callback: (payload: { sessionId: string; exitCode: number }) => void,
        tabId: string
      ) => () => void;
      onSshOutput: (
        callback: (payload: import("./shared/terminalDiagnosis").TerminalOutput) => void,
        tabId: string
      ) => () => void;
      onSshExit: (
        callback: (payload: import("./components/terminal/sshReconnect").SshEnd) => void,
        tabId: string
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
