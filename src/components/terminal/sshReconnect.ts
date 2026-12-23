import type { Terminal } from "@xterm/xterm";
import type { CommandSummary, TerminalOutput } from "../../shared/terminalDiagnosis";

export type SshEnd = {
  sessionId: string; attemptId?: string; tabId?: string; exitCode?: number;
  kind?: "network" | "manual-reconnect" | "auth" | "trust" | "local-close" | "remote-exit" | "unknown" | "target-changed" | "busy";
};
export type Dial = { attemptId: string; previousSessionId?: string; reason: "initial" | "auto" | "manual" };
export type SshState = { phase: "connecting" | "waiting" | "offline" | "connected"; message: string; blocked?: boolean };
type Handlers = {
  connect: (dial: Dial) => Promise<Partial<SshEnd> & {error?: string}>;
  kill: (input: Partial<Dial> & {sessionId?: string; forget?: boolean}) => void;
  ready: (id: string, reconnect: boolean) => void;
  output: (frame: TerminalOutput) => void;
  end: (id: string, exited: boolean) => void;
  change: (state: SshState) => void;
};
const delays = [2,5,10];

// A single owner for retries and pending first frames, scoped to one mounted tab.
export class SshReconnect {
  private timer?: ReturnType<typeof setTimeout>;
  private pending?: Dial;
  private live?: string;
  private previous?: string;
  private frames: TerminalOutput[] = [];
  private bytes = 0;
  private retries = 0;
  private connectedAt = 0;
  private disposed = false;
  constructor(private handlers: Handlers) {}

  private resetPending() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = undefined;
    this.frames = [];
    this.bytes = 0;
  }

  async start(reason: Dial["reason"] = "initial") {
    if (this.disposed || this.live || this.pending || this.timer) return;
    if (reason === "manual") this.retries = 0;
    const dial = {attemptId:crypto.randomUUID(), previousSessionId:this.previous, reason};
    this.pending = dial;
    this.handlers.change({phase:"connecting",message:reason === "auto" ? `正在重连 ${this.retries}/3` : "正在连接 SSH"});
    try {
      const result = await this.handlers.connect(dial);
      if (this.pending !== dial) return; // kill by attempt ID also covers a just-opened session.
      if (result.attemptId && result.attemptId !== dial.attemptId) throw new Error("连接已变化，请重试");
      if (!result.sessionId || result.error) {
        this.resetPending();
        const message = result.error || "连接失败";
        if (reason === "auto" && result.kind === "network") this.schedule();
        else this.handlers.change({phase:"offline",message,blocked:result.kind === "target-changed"});
        return;
      }
      const frames = this.frames;
      this.resetPending();
      this.live = result.sessionId;
      this.connectedAt = Date.now();
      this.handlers.ready(this.live, !!this.previous);
      for (const frame of frames) if (frame.sessionId === this.live) this.handlers.output(frame);
      this.handlers.change({phase:"connected",message:""});
    } catch (err) {
      if (this.pending !== dial && !this.live) return;
      this.handlers.kill({ ...dial });
      this.live = undefined;
      this.resetPending();
      this.handlers.change({phase:"offline",message:(err as Error).message});
    }
  }

  output(frame: TerminalOutput) {
    if (this.disposed || !frame.sessionId) return;
    if (frame.sessionId === this.live) this.handlers.output(frame);
    else if (this.pending && this.pending.attemptId === frame.attemptId) {
      this.bytes += frame.data.length;
      if (this.bytes > 512 * 1024 || this.frames.length >= 512) this.cancel("首屏输出过大，请重新连接");
      else this.frames.push(frame);
    }
  }

  exit(event: SshEnd) {
    if (this.disposed || !event.sessionId) return;
    const live = event.sessionId === this.live;
    if (!live && (!this.pending || this.pending.attemptId !== event.attemptId)) return;
    if (live && Date.now() - this.connectedAt >= 30000) this.retries = 0;
    this.resetPending();
    this.previous = event.sessionId;
    this.live = undefined;
    const normal = event.kind === "remote-exit" || event.kind === "local-close";
    if (live || normal) this.handlers.end(event.sessionId, normal);
    if (normal) {
      // A draft can keep the tab alive after logout. The server slot is gone.
      this.previous = undefined;
      this.handlers.change({phase:"offline",message:"SSH 已退出"});
      return;
    }
    if (live && event.kind === "manual-reconnect") {
      void this.start("manual");
      return;
    }
    if (event.kind === "network") this.schedule();
    else this.handlers.change({phase:"offline",message:"SSH 连接已断开"});
  }

  private schedule() {
    if (this.disposed) return;
    const seconds = delays[this.retries];
    if (!seconds) {
      this.handlers.change({phase:"offline",message:"SSH 重连失败 · 已尝试 3 次"});
      return;
    }
    this.retries++;
    const due = Date.now() + seconds * 1000;
    const tick = () => {
      const left = Math.ceil((due-Date.now()) / 1000);
      if (left <= 0) {
        this.timer = undefined;
        void this.start("auto");
      } else {
        this.timer = setTimeout(tick, 1000);
        this.handlers.change({phase:"waiting",message:`SSH 已断开 · ${left} 秒后重连 ${this.retries}/3`});
      }
    };
    tick();
  }

  cancel(message = "已取消连接") {
    if (this.live || this.disposed) return;
    const attempt = this.pending;
    this.resetPending();
    if (attempt) this.handlers.kill(attempt);
    this.handlers.change({phase:"offline",message});
  }

  owns(id: string) { return this.pending?.attemptId === id; }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.live || this.pending || this.previous)
      this.handlers.kill({sessionId:this.live, previousSessionId:this.previous, attemptId:this.pending?.attemptId, forget:true});
    this.live = undefined;
    this.resetPending();
  }
}

export type SshArchive = {
  sessionId: string; host?: string; time: number; lines: string[]; anchor: number; truncated: boolean;
  commands: {row: CommandSummary; line: number}[];
};
export function archiveScreen(term: Pick<Terminal,"buffer"|"rows">, sessionId: string, commands: SshArchive["commands"]): SshArchive {
  const buffer = term.buffer.normal;
  const end = Math.min(buffer.length, buffer.baseY + term.rows);
  const start = Math.max(0, Math.min(end-2000,buffer.viewportY));
  const lines: string[] = [];
  const encoder = new TextEncoder();
  let remaining = 1024*1024;
  // Keep the viewport even when the user was reading earlier output.
  let first = Math.max(start,buffer.viewportY);
  function read(i: number) {
    const line = buffer.getLine(i)?.translateToString(true) ?? "";
    const safe = /password|passphrase|verification code|验证码|密码|authorization|token[=: ]|secret[=: ]|api[_-]?key[=: ]|private key/i.test(line)
      ? "[已隐藏敏感行]" : line;
    remaining -= encoder.encode(safe).length+1;
    return remaining < 0 ? undefined : safe;
  }
  for (let i=first; i<end && lines.length<2000; i++) {
    const text = read(i);
    if (text === undefined) break;
    lines.push(text);
  }
  const previous: string[] = [];
  while (first>start && lines.length+previous.length<2000) {
    const text = read(first-1);
    if (text === undefined) break;
    previous.push(text);
    first--;
  }
  return { sessionId, time:Date.now(), lines:[...previous.reverse(), ...lines], anchor:buffer.viewportY-first,
    truncated:first>0 || first+lines.length<end,
    commands:commands.slice(0,20).map(({row,line})=>({row,line:line-first})) };
}
