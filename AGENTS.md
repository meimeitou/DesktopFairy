# AGENTS.md

macOS desktop Live2D companion app. Electron + React 19 + TypeScript + Live2D Cubism SDK.

See [docs/arch.md](docs/arch.md) for the full product and module architecture. Keep this file focused on agent-productive conventions and recurring pitfalls.

## Commands

```bash
make dev          # preferred over npm run dev (sets DEVTOOLS=1 DEVTOOLS_MODE=detach)
make dev DEVTOOLS=0  # without DevTools
make lint         # eslint only (no typecheck command; tsc -b runs as part of build)
npm run build     # tsc -b && vite build && electron-builder
npm run build:dir # faster build, no DMG installer
make build-adhoc  # unsigned ad-hoc DMG (no Apple Developer account needed)
```

No tests in CI, but `npm test` runs vitest (renderer/shared unit tests). `lint` is the primary pre-commit check; `tsc -b` runs as part of `npm run build`.

## Working Defaults

- Reply in Chinese except for code, paths, commands, and established technical terms.
- Prefer `make dev` over `npm run dev` when you need to run the app locally; it sets the expected DevTools defaults.
- Prefer `make lint` / `npm test` for focused validation. Use `npm run build` only when changes touch bundling, Electron packaging, or TypeScript boundaries that lint cannot cover.
- Link to existing docs instead of re-embedding architecture prose in new customization files.

## Architecture Gotchas

- **Multi-window via query param**: Single `index.html`, `?window=` selects the page. Not React Router. `?window=chat` and `?window=settings` both route to `ChatApp` (settings is a tab inside it). `?window=tip&text=...` for selection popup.
- **ChatApp keep-alive**: `ChatPage`, `TerminalPage`, and the browser pane stay mounted. The left rail switches the workspace; browser pages open as top tabs. Settings is an overlay. Don't unmount chat, terminal, or browser when switching, or session, PTY, and webview state will be lost.
- **Electron main process is CJS**: All `electron/*.cjs` files use `require()`. Renderer (`src/`) is ESM. Do not mix.
- **Main process hot-reload (dev only)**: In dev, `electron/*.cjs` changes auto-trigger `app.relaunch()` + `app.exit(0)` via an `fs.watch` watcher in `main.cjs` (debounced 300ms). Vite HMR still only applies to renderer (`src/`). Disable with `ELECTRON_HOT_RELOAD=0 make dev`. Production builds are unaffected (`isDev` gate).
- **`src/live2d/framework/` is read-only**: Unmodified Cubism SDK. Import via `@framework` alias (configured in both `vite.config.ts` and `tsconfig.app.json`). Never edit framework files.
- **Zustand is in package.json but unused**: State is React `useState` + `localStorage` + IPC. Do not introduce Zustand stores without explicit request.

## IPC: Adding a New Channel

Must update **two** places or the channel will be silently rejected at runtime:

1. `allowedChannels` array in `electron/preload.cjs`
2. `ipcMain.handle()` in the relevant `electron/*Service.cjs` file

For push events (main → renderer), also add `ipcRenderer.on` listener helpers in `preload.cjs` and types in `src/electron.d.ts`.

**Agent stream channels** (registered in `aiStreamService.cjs`):

| Invoke | Push events |
| ------ | ----------- |
| `ai:stream_open` | `chat:stream:chunk/done/error`, `agent:stream:tool`, `ai:stream:chunk/done/error` |
| `ai:stream_attach` / `ai:stream_detach` | — |
| `ai:stream_abort` | — |
| `ai:tool:allow_for_task` | `agent:stream:task_auto` |

Window geometry APIs (`windowGetSize`, `windowSetSize`, etc.) are dedicated methods on `electronAPI`, not in the whitelist — they go through their own `ipcRenderer.invoke` calls.

## macOS Window Pitfalls

- **Custom drag, not CSS**: Use `mousedown` + `mousemove` + `windowSetPosition` (see `MainView.tsx`). CSS `-webkit-app-region: drag` is unreliable on transparent windows and breaks cross-Space moves.
- **Close = hide**: Both windows intercept `close` with `e.preventDefault()` + `hide()`. Actual quit happens via `before-quit` removing the listener. Do not call `destroy()` on these windows.
- **Always-on-top must be re-asserted**: `floatWindowOnAllSpaces()` sets `screen-saver` level + `setVisibleOnAllWorkspaces(true)`. Re-call after `moved` and `focus` events or the window loses its floating status.
- **Dock icon hidden**: `app.dock.hide()`. `app.on('activate')` re-shows the main window (standard macOS accessory app pattern).

## Settings Propagation

Settings live in `localStorage` key `da_settings` in the renderer. Calling `settings:sync` IPC writes to `userData/da_settings.json` on disk and broadcasts `settings:updated` to all windows. **localStorage-only changes do not propagate** to other windows or the main process. Always call `settings:sync` after mutating settings.

Startup: disk file is read first (via `settings:load:sync`), falls back to localStorage.

## Agent Runtime

本地聊天和绑定终端的主机对话通过 `ai:stream_open` 使用 Pi Coding Agent。查看 [会话、路由与重连](docs/arch.md) 了解模型上下文、工具审批和流事件。

- 主进程通过 `piAgent.cjs` 订阅 Pi 会话事件，`AiStreamManager` 按 topic 管理请求生命周期。每个 topic 的 Pi JSONL 是模型上下文来源，聊天视图和待发送队列存放在 `userData/pi-chat/`。
- 新增聊天面时复用 `useAgentChatSession.ts` 与 `src/shared/agentSession.ts`。关窗重连通过 `ai:stream_attach` 回放，发送前检查同 topic 的 `streaming`。
- Stop / 删除 topic 取消当前请求和审批。内置工具以 `executeAgentTool` 为执行入口，Pi 扩展工具通过 `tool_call` 接入审批。完成事件由 chunk bridge 发出。

## Agent System Prompt

Agent config lives at `settings.agents` (`AgentConfig` in `src/shared/agent.ts`). The system prompt is built in the **main process** by `buildAgentSystemPrompt()` in `electron/agentService.cjs`, NOT in the renderer. The renderer passes `agentConfig` via `ai:stream_open`; any system message in the renderer payload is stripped and replaced in main.
Prompt assembly order: `soul` → skills block → hardcoded tool guidance → chat-mode suffix.

- **`soul`** (SOUL.md): agent's purpose, personality, execution rules. Migrated from legacy `instructions` field by `normalizeAgentConfig`.
- Pi plugins manage user preferences. The bundled `pi-memory` integration in `electron/ai/plugins/piMemory.cjs` loads entries filtered by `electron/ai/plugins/memoryStore.cjs`.

## Chat Context

`trimMessagesForApi` caps at 40 messages / 24k chars. `filterForApi` strips `type: 'clear'` markers. These run before every API call.

## Live2D

- **Custom protocol**: Models loaded via `dfmodel://local/...` registered in `electron/live2dService.cjs`. Resources stream from user's chosen directory — never copied.
- **Expression fallback**: `notifyLive2DIfReactive` (in `src/shared/live2dReactions.ts`) intersects desired expressions against model's available set. No match → random motion. When `live2dReactive` is on, the 8-second random expression timer is disabled.

## TypeScript Config

`strict: false` in `tsconfig.app.json`. `noUnusedLocals` and `noUnusedParameters` are both `false`. Don't assume strict type checking is enforced — lint is the only active check.

<!-- graft:start -->
## Graft — repo context graph

This repo is indexed in `graft/`: small linked markdown nodes that explain each
system and carry exact file:line spans, kept in sync with the code through git.

For ANY task here — understanding how something works, finding where code lives,
or scoping a change — get context from the graph before grepping or opening
source files. Re-ask freely (it's cheap) and reuse literal identifiers you
already have (symbol, error string, file name) as the query. New to this repo?
Run `graft map` first — a token-budgeted orientation (dir clusters, hubs,
hotspots), no LLM, no key.

- Run `graft ask "<your question>" --source` → ranked nodes with the relevant
  code spans inlined (each hit's ≤8-line crux by default; `--full` for whole
  definitions when the crux isn't enough). Match the tool to the task shape:
  for understanding or editing, the top node IS the answer — cite its
  `covers:` file:line spans and edit straight from `--source`. For
  exhaustive tasks ("every occurrence / every caller of this pattern"), ranked
  results are top-N, not complete — run `graft grep "<literal>"` instead
  (exhaustive over indexed files, grouped by enclosing symbol), falling back
  to raw `grep -rn` only for unindexed files.
- `graft skeleton <file>` → every definition's signature + span, ~10× cheaper
  than reading the file; use it to skim an API surface.
- `graft callers <symbol>` gives precomputed, exact edges — who calls this.
  Add `--direction out` for what it calls, or `--depth N` to walk
  transitively for the full blast radius. For structural questions, skip
  ranking and use this directly.
- Or browse: `graft/INDEX.md` lists every node; follow the links.
- Monorepos and folders of multiple repos rank fairly across sub-projects —
  hits carry `[scope/]` labels naming which one they're from. Narrow with
  `graft ask "<task>" --in <scope>/` once you know where you're working.

If a returned span is truncated ("+N more lines"), open the file at that exact
range before finalizing. Only open source files when a node genuinely lacks a
needed detail, and then at the exact file:line the node points to — never
re-read whole files.

After big code changes, refresh the graph with `graft build` (deterministic,
no API key, $0).
<!-- graft:end -->
