import type { IDisposable, IMarker, Terminal } from "@xterm/xterm";
import { warning } from "@cherrystudio/ui";
import { locateBlock, registerBlock, registerCommands, type BlockLink } from "../../shared/terminalBlockNavigation";
import type { CommandBoundary, CommandState, CommandSummary, TerminalOutput } from "../../shared/terminalDiagnosis";

const MAX_BLOCKS = 200;
type MenuSource = "block" | "history" | "multi";
type Block = {
  row: CommandSummary;
  start: IMarker;
  end?: IMarker;
  button: HTMLButtonElement;
  link?: BlockLink;
  unregister?: () => void;
  outputOnly: boolean;
};

export function commandStatus(row: CommandSummary, now: number) {
  const code = row.exitCode;
  const state = { running: "运行中", exited: code === 130 ? "退出 130，可能已中断" : `退出 ${code}`,
    cancelled: "已取消", disconnected: "已断开", "timed-out": "等待超时，进程状态未知", unknown: "状态未知" }[row.status];
  const elapsed = row.durationMs ?? Math.max(0, now - row.startedAt);
  return `${state} · ${(elapsed / 1000).toFixed(1)}s`;
}

// The xterm write buffer runs callbacks in parser order, including zero-length
// writes. Cursor positions read from IPC handlers would race the parser.
export function writeFrame(term: Pick<Terminal, "write">, { data, boundaries }: TerminalOutput,
  accept: (boundary: CommandBoundary) => void) {
  if (!boundaries?.length || boundaries.some(({ at }, i) =>
    !Number.isInteger(at) || at < (boundaries[i - 1]?.at ?? 0) || at > data.length)) {
    term.write(data);
    return;
  }
  let offset = 0;
  for (const boundary of boundaries) {
    term.write(data.slice(offset, boundary.at), () => accept(boundary));
    offset = boundary.at;
  }
  if (offset < data.length) term.write(data.slice(offset));
}

export class TerminalBlocks {
  private readonly blocks = new Map<string, Block>();
  private readonly listeners = new Set<() => void>();
  private readonly disposables: IDisposable[];
  readonly term: Terminal;
  assist?: import("./TerminalAssist").AssistController;
  assistPending = false;
  setAssistPending(value: boolean) {
    if (this.assistPending === value) return;
    this.assistPending = value;
    this.notify();
  }
  registerAssist(controller: NonNullable<TerminalBlocks["assist"]>) {
    this.assist = controller;
    return () => { if (this.assist === controller) this.assist = undefined; };
  }
  private readonly gutter: HTMLElement;
  readonly sessionId: string;
  readonly tabId: string;
  private pending?: IMarker;
  private disposed = false;
  private generation = 0;
  menu?: { commandId: string; x: number; y: number; source: MenuSource };
  selectionText() { return this.term.getSelection(); }
  showMenu(commandId?: string, x = 0, y = 0, source: MenuSource = "block") {
    if (!commandId && !this.menu) return;
    this.menu = commandId ? { commandId, x, y, source } : undefined;
    this.notify();
  }
  private visible = true;
  setVisible(visible: boolean) {
    this.visible = visible;
    if (visible) this.paint();
  }
  private frame = 0;
  private revision = 0;
  private selection?: string;
  private flash?: IDisposable;
  private timer?: ReturnType<typeof setTimeout>;
  state?: CommandState;
  private recent = new Map<string, CommandSummary>();

  constructor(term: Terminal, gutter: HTMLElement, tabId: string, sessionId: string) {
    this.term = term;
    this.gutter = gutter;
    this.tabId = tabId;
    this.sessionId = sessionId;
    const off = window.electronAPI.onTerminalCommandChanged?.(this.receive, sessionId);
    this.disposables = [
      { dispose: registerCommands(sessionId, id => this.reveal(id)) },
      term.onRender(this.paint), term.onScroll(this.paint), term.onResize(this.paint),
      term.buffer.onBufferChange(() => { this.paint(); this.notify(); }),
      { dispose: () => off?.() },
    ];
    this.loadHistory();
  }

  subscribe = (listen: () => void) => {
    this.listeners.add(listen);
    return () => { this.listeners.delete(listen); };
  };
  snapshot = () => this.revision;
  private notify() {
    this.revision++;
    for (const listen of this.listeners) listen();
  }

  loadHistory() {
    void window.electronAPI.invoke("terminal:command:state", {
      tabId: this.tabId, sessionId: this.sessionId, includeRecent: true,
    }).then(data => this.receive(data as CommandState)).catch(() => {});
  }

  private receive = (state: CommandState) => {
    if (this.disposed || state.sessionId !== this.sessionId || state.tabId !== this.tabId ||
        state.revision < (this.state?.revision ?? 0)) return;
    this.state = state;
    if (state.recent) this.recent = new Map(state.recent.map(row => [row.commandId, row]));
    const latest = state.latest;
    if (latest && !this.recent.has(latest.commandId)) {
      this.recent = new Map([[latest.commandId, latest], ...this.recent]);
      if (this.recent.size > 20) this.recent.delete([...this.recent.keys()][20]);
    }
    if (latest) {
      const block = this.blocks.get(latest.commandId);
      if (block && block.row.status === "running") this.update(block, latest);
    }
    this.notify();
  };

  get history() { return [...this.recent.values()]; }
  get selected() { return this.selection && this.blocks.get(this.selection)?.row; }
  get normal() { return this.term.buffer.active.type === "normal"; }
  hasEvidence(id: string) { return this.recent.has(id); }
  get(id: string) { return this.blocks.get(id); }

  write(output: TerminalOutput) {
    const generation = this.generation;
    writeFrame(this.term, output, boundary => {
      if (this.disposed || generation !== this.generation || !this.normal) return;
      if (boundary.kind === "prompt") {
        this.pending?.dispose();
        this.pending = this.term.registerMarker();
        return;
      }
      const id = boundary.row.commandId;
      if (boundary.kind === "start") {
        this.begin(this.recent.get(id) ?? boundary.row);
      } else {
        const block = this.blocks.get(id);
        if (!block) return;
        block.end?.dispose();
        block.end = this.term.registerMarker();
        this.update(block, boundary.row);
      }
      this.notify();
      this.paint();
    });
  }

  private begin(row: CommandSummary) {
    const buffer = this.term.buffer.normal;
    const candidate = this.pending;
    this.pending = undefined;
    const valid = candidate && !candidate.isDisposed && candidate.line < buffer.baseY + buffer.cursorY;
    if (!valid) candidate?.dispose();
    const start = valid ? candidate : this.term.registerMarker();
    if (!start) return;
    const id = row.commandId;
    this.remove(id);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "tc-mark";
    button.dataset.commandId = id;
    button.hidden = true;
    this.gutter.append(button);
    const block: Block = { row, start, button, outputOnly: !valid };
    this.blocks.set(id, block);
    start.onDispose(() => this.remove(id));
    if (row.source === "agent" && row.tool) {
      block.link = {
        tool: row.tool, tabId: this.tabId, sessionId: this.sessionId, commandId: id,
        outputOnly: !valid, reveal: () => this.reveal(id),
      };
      block.unregister = registerBlock(block.link);
    }
    button.onmousedown = event => { event.preventDefault(); event.stopPropagation(); };
    button.oncontextmenu = event => {
      event.preventDefault();
      event.stopPropagation();
      this.showMenu(id, event.clientX, event.clientY);
    };
    button.onkeydown = event => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        event.preventDefault();
        const rect = button.getBoundingClientRect();
        this.showMenu(id, rect.right, rect.top);
      }
    };
    button.onclick = () => {
      if (block.link) locateBlock(block.link, "chat");
      else this.reveal(id);
    };
    button.onmouseenter = () => this.update(block, block.row);
    this.update(block, row);
    if (this.blocks.size > MAX_BLOCKS + (row.status === "running" ? 1 : 0)) {
      this.remove(this.blocks.keys().next().value!);
    }
  }

  private update(block: Block, row: CommandSummary) {
    block.row = row;
    const button = block.button;
    const pi = row.source === "agent";
    const state = row.status === "running" ? "running" :
      row.status !== "exited" || row.exitCode === 130 ? "stopped" : row.exitCode ? "failed" : "success";
    button.dataset.source = row.source;
    button.dataset.status = state;
    button.textContent = pi ? "Pi" : { running: "●", stopped: "▪", failed: "×", success: "✓" }[state];
    button.title = [pi ? "Pi" : "Shell", commandStatus(row, Date.now()),
      block.link ? "查看对话" : block.outputOnly ? "定位输出" : "定位命令"].join(" · ");
    button.setAttribute("aria-label", button.title);
    if (this.blocks.size > MAX_BLOCKS && row.status !== "running") this.remove(this.blocks.keys().next().value!);
  }

  // No React updates while scrolling. Measure the rendered cell grid once per
  // frame to account for fractional line heights and fit/zoom changes.
  private paint = () => {
    if (this.frame || this.disposed || !this.visible) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (!this.visible) return;
      const { term, gutter } = this;
      const hideGutter = !this.normal;
      if (gutter.hidden !== hideGutter) gutter.hidden = hideGutter;
      if (hideGutter || !this.blocks.size) return;
      const screen = term.element?.querySelector<HTMLElement>(".xterm-screen");
      if (!screen) return;
      const height = screen.getBoundingClientRect().height / term.rows;
      const view = term.buffer.active.viewportY;
      for (const [id, { button, start, end }] of this.blocks) {
        const line = start.line - view;
        const hidden = line < 0 || line >= term.rows || !height;
        if (button.hidden !== hidden) button.hidden = hidden;
        if (hidden) continue;
        const rows = end && !end.isDisposed ? end.line - start.line : 1;
        button.style.top = `${line * height}px`;
        button.style.height = `${height}px`;
        button.style.setProperty("--block-height", `${Math.max(0, rows - 1) * height}px`);
        button.classList.toggle("selected", id === this.selection);
      }
    });
  };

  reveal(id: string) {
    const block = this.blocks.get(id);
    if (!block || block.start.isDisposed) {
      warning("该命令已滚出终端历史");
      return true;
    }
    if (!this.normal) {
      warning("请先退出全屏交互程序");
      return true;
    }
    if (!this.gutter.clientHeight || getComputedStyle(this.gutter).visibility !== "visible") return false;
    this.selection = id;
    this.term.scrollToLine(Math.max(0, block.start.line - Math.floor(this.term.rows / 3)));
    this.flash?.dispose();
    clearTimeout(this.timer);
    const decoration = this.term.registerDecoration({ marker: block.start, width: this.term.cols, layer: "top" });
    decoration?.onRender(el => el.classList.add("tc-line-flash"));
    this.flash = decoration;
    this.timer = setTimeout(() => decoration?.dispose(), 1500);
    this.notify();
    this.paint();
    return true;
  }

  deselect(scroll = false) {
    this.selection = undefined;
    this.flash?.dispose();
    clearTimeout(this.timer);
    if (scroll) this.term.scrollToBottom();
    this.paint();
    this.notify();
  }

  private remove(id: string) {
    const block = this.blocks.get(id);
    if (!block) return;
    this.blocks.delete(id);
    if (this.menu?.commandId === id && this.menu.source === "block") this.menu = undefined;
    block.unregister?.();
    block.button.remove();
    block.start.dispose();
    block.end?.dispose();
    if (this.selection === id) this.deselect();
    this.notify();
  }

  clear() {
    this.generation++;
    this.pending?.dispose();
    this.pending = undefined;
    for (const id of this.blocks.keys()) this.remove(id);
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    clearTimeout(this.timer);
    this.listeners.clear();
    for (const item of this.disposables) item.dispose();
    this.clear();
  }
}
