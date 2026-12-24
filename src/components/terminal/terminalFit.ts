import { FitAddon } from "@xterm/addon-fit";
import type { Terminal } from "@xterm/xterm";

// Inline TUIs may erase scrollback (CSI 3 J) and replay the transcript on
// SIGWINCH. xterm then leaves a reader at line zero of the rebuilt buffer.
export class TerminalFit extends FitAddon {
  private stopWatching?: () => void;

  constructor(private readonly term: Terminal) {
    super();
  }

  override fit() {
    const term = this.term;
    const { cols, rows } = term;
    const buffer = term.buffer.active;
    const top = buffer.viewportY;
    const follow = top === buffer.baseY;
    const line = (index: number) => buffer.getLine(index)?.translateToString(true);
    const anchor = buffer.type === "normal" && !follow && top > 0
      ? [line(top), line(top + 1), line(top + 2)]
      : undefined;

    super.fit();
    if (term.cols === cols && term.rows === rows) return;
    this.stopWatching?.();
    if (buffer.type !== "normal") return;
    if (follow && buffer.viewportY < buffer.baseY) term.scrollToBottom();
    if (!anchor?.some(text => text?.trim())) return;

    const stop = () => {
      clearTimeout(timer);
      erase.dispose();
      change.dispose();
      interaction.abort();
      parsed.dispose();
      this.stopWatching = undefined;
    };
    let erased = false;
    const erase = term.parser.registerCsiHandler({ final: "J" }, params => {
      if (params[0] === 3) erased = true;
      return false; // Let xterm process the erase normally.
    });
    const change = term.buffer.onBufferChange(stop);
    // onScroll also fires for terminal output, including the erase itself.
    const interaction = new AbortController();
    for (const event of ["wheel", "pointerdown", "keydown"]) {
      term.element?.addEventListener(event, stop, { capture: true, signal: interaction.signal });
    }
    const parsed = term.onWriteParsed(() => {
      if (!erased) return;
      if (buffer.viewportY !== 0) return stop();
      // Bound the work even for very long histories. Ignore ambiguous matches.
      const limit = Math.min(buffer.baseY, top + 2 * rows);
      let match = -1;
      for (let i = Math.max(0, top - 2 * rows); i <= limit; i++) {
        if (!anchor.every((text, offset) => text === line(i + offset))) continue;
        if (match !== -1) return stop();
        match = i;
      }
      if (match < 0) return;
      stop();
      term.scrollToLine(match);
    });
    const timer = setTimeout(stop, 1500);
    this.stopWatching = stop;
  }

  override dispose() {
    this.stopWatching?.();
    super.dispose();
  }
}
