# DesktopFairy — 技术架构文档

> 版本：v3.0 | 日期：2026-06-24  
> 技术栈：Electron + React 19 + TypeScript + Live2D Cubism SDK

---

## 1. 项目概述

DesktopFairy 是基于 Pi Coding Agent 的 macOS 应用，提供桌面智能体和智能体终端（本机与 SSH）。两个入口共用 Pi 会话管理和工具审批。桌面智能体可以独立使用文件、知识库和浏览器工具。智能体终端将对话绑定到本机 PTY 或 SSH 会话，在同一工作区并排显示对话和终端。

**已实现能力**：

| 模块 | 状态 | 说明 |
|------|------|------|
| 桌面智能体 | ✓ | 独立对话与任务执行，支持文件、知识库、浏览器、技能和 MCP |
| 智能体终端 | ✓ | 对话绑定本机或 SSH 终端，支持命令执行、人工接管、分步排障与结果验证 |
| 透明悬浮主窗 | ✓ | Live2D 渲染、自定义拖动、跨 Space 置顶 |
| 聊天窗口 | ✓ | 流式对话、Markdown、附件、清除上下文、AI 压缩上下文 |
| 多会话管理 | ✓ | 侧边栏新建 / 切换 / 重命名 / 删除；每会话独立持久化 |
| 智能体配置 | ✓ | 各智能体独立配置模型、系统提示词、工具、技能、MCP 与知识库 |
| 快捷指令 | ✓ | `/compact` 压缩上下文、`/<skill-id>` 指定技能 |
| 执行模式 | ✓ | 审批 / 智能 / 只读 / 自动 |
| 统一设置壳 | ✓ | 左侧导航 + 设置覆盖层，工作区 keep-alive |
| AI 服务商配置 | ✓ | OpenAI 兼容 + Ollama，多 Provider、检测连接 |
| 划词助手 | ✓ | 快捷键 / 自动弹出、工具栏动作、跳转聊天 |
| Live2D 配置 | ✓ | 模型切换、窗口尺寸、缩放、位置偏移 |
| Live2D 本地模型 | ✓ | 浏览目录选择 `*.model3.json`，`dfmodel://` 直读 |
| Live2D 拟人化反应 | ✓ | 聊天生命周期驱动表情；可开关 `live2dReactive` |
| 系统托盘 | ✓ | 显示/隐藏模型、打开设置、退出 |
| 区域截图 | ✓ | macOS `screencapture -i`，托盘 / 聊天输入栏触发 |
| 网络搜索 | ✓ | DuckDuckGo / Tavily / Brave / SearXNG |
| TTS | ✗ | 仅有设置开关，未接入播放 |
| ASR | ✗ | 未实现 |

**设计原则**：优先可运行、可扩展；不做 Agent 平台与大而全编排。

---

## 2. 技术选型

| 层次 | 技术 | 说明 |
|------|------|------|
| 桌面壳 | Electron | 主进程 IPC、托盘、全局快捷键、文件对话框 |
| UI | React 19 + TypeScript + Vite | 单页多窗口路由（`?window=` 参数） |
| 角色渲染 | Live2D Cubism SDK (WebGL2) | `Live2DController` → `Live2DModel` |
| AI 接入 | 主进程 HTTP + IPC 流式回推 | 避免 CORS；OpenAI 兼容与 Ollama |
| 配置存储 | localStorage + 磁盘 JSON | 键名 `da_settings`；主进程同步划词等子系统 |

---

## 3. 窗口与路由

单入口 `index.html`，由 `src/App.tsx` 根据 URL 参数选择页面：

| 参数 | 页面 | 窗口 |
|------|------|------|
| （默认） | `MainView` | 透明 Live2D 主窗 |
| `?window=chat` | `ChatApp` | 聊天 + 设置 Tab |
| `?window=chat&view=settings` | `ChatApp`（设置 Tab） | 同上 |
| `?window=tip&text=…` | `TipView` | 划词工具栏小窗 |

```
┌─────────────────┐     ┌──────────────────────────────┐
│   MainView      │     │         ChatApp              │
│  Live2DCanvas   │     │  ┌────────┬────────┐         │
│  hover → 聊天   │     │  │ 对话   │  设置   │         │
└────────┬────────┘     │  │ChatPage│Settings│         │
         │              │  └────────┴────────┘         │
         │  open_chat    └──────────────────────────────┘
         └──────────────────────────────────────────────►

选词 ──► TipView（工具栏）──► open_chat_with_payload ──► ChatPage
```

**ChatApp**（`src/pages/ChatApp.tsx`）：左侧导航列出智能体，以及当前已打开的主机会话。本机和已保存主机都要先连接才会出现在主机分组里。主机分组行右侧有新增主机和连接主机两个图标。新增主机打开设置里的远程主机表单；连接主机选出目标后，左侧打开绑定该终端的对话、右侧打开终端。已保存主机不全部铺在左栏。标题栏左侧的侧栏按钮会把左侧导航向左收起隐藏。顶部标签是当前工作区入口，浏览器标签页也作为顶部标签打开。关闭当前标签后，即使会话选中状态尚未切换，该标签也不会被重新加回。当前已是空白新对话时，再次新建会继续使用这一条。右键标签可关闭、固定、改标题和颜色。未合并的标签可以把标签移到左侧或右侧拆分窗格；已经合并的标签只显示取消拆分。拖一个未合并的标签到另一个标签上时，会先显示那个标签的页面，再把拖着的标签放到这一页的左侧或右侧，松手后两边合并成左右分屏。已经合并的标签仍只在标签栏里排序。标签拖动只在指针移出窗口后才移动窗口。拆分后左右窗格里的标签保持绑定并同时显示，顶部合并成一个标签，图标用左右两侧的综合图标；关闭该标签会同时关闭左右两侧。左右都是对话时，切换两侧操作不会改掉另一侧正在显示的会话。左右窗格中间可以拖动调整宽度，双击分隔条恢复默认比例。主机连接后的默认分屏是左侧对话、右侧终端，终端占三分之二。每组左右绑定各自保留，连接另一台主机不会解开之前的绑定。点未绑定的标签会单独显示这一页，绑定关系保留，再点合并标签会回到对应拆分。点还没有对话的智能体会打开该智能体的空白对话页，并取消当前标签选中。关闭终端标签会结束对应会话；终端会话关掉后，对应的绑定对话标签也会一起收起。本机终端标签显示「本机」，不跟 shell 提示符改名。设置以覆盖层打开。macOS 使用 `titleBarStyle: 'hidden'` + overlay。

**SettingsPage**（嵌入 ChatApp）：侧栏 Tab — AI 模型、工具、划词助手、网络搜索、Live2D 配置、关于。内容栏居中，表单按分组卡片和左右行排列。智能体在左侧导航右键操作，新建和设置用弹窗，不放在设置页。

---

## 4. 架构分层（当前实现）

```
┌─────────────────────────────────────────────────────────┐
│  Electron Main (electron/main.cjs + *.cjs)              │
│  窗口 · 托盘 · IPC · 聊天 HTTP · 划词 hook · 文件读取    │
├─────────────────────────────────────────────────────────┤
│  Preload (electron/preload.cjs) — IPC 白名单             │
├─────────────────────────────────────────────────────────┤
│  React UI                                               │
│  MainView │ ChatApp/ChatPage │ Settings │ TipView       │
├──────────────────────────┬──────────────────────────────┤
│  Live2D Pipeline         │  Shared State (src/shared/)    │
│  Canvas→Controller→Model │  settings · providers · chat │
└──────────────────────────┴──────────────────────────────┘
```

未引入 Zustand/Redux；状态以 React `useState` + `localStorage` 为主，跨窗通过 IPC 事件同步。

---

## 5. 核心模块

### 5.1 Desktop Shell

**主窗**（`createMainWindow`）：

- 透明、无边框、不可缩放（尺寸由设置控制）
- 关闭 = 隐藏；Dock `activate` 恢复
- 自定义拖动（`MainView.tsx` + `windowSetPosition`），支持跨 Space
- `floatWindowOnAllSpaces()`：`screen-saver` 级别置顶

**聊天窗**（`createChatWindow`）：普通不透明窗，可缩放，760×680 默认；**关闭 = 隐藏**（与主窗一致）。

**ChatApp Tab**：`ChatPage` 与 `SettingsPage` 同时挂载，CSS 切换可见性，避免切换 Tab 丢失对话 state。

**托盘**：设置、显示/隐藏模型、退出（Live2D 相关项已移至设置页）。

macOS 托盘使用 `trayIconTemplate.png`（16pt，配套 `@2x`）且不附加标题，缺图时才回退为 emoji。启动延迟检查及显示器变化复用同一个 Tray，不重复销毁重建；菜单栏空间不足时仍可能被系统收起。

启动设置迁移由 `electron/startupSettings.cjs` 捕获异常。迁移失败时仍创建托盘和窗口并显示恢复提示，暂停会话 IPC（包括可能回写索引的读取回退）及快捷键设置写入；`settings:sync` 迁移重试成功后解除保护，避免以空索引覆盖损坏数据。

**macOS 菜单**：应用名菜单（设置、显示/隐藏、退出）+ 编辑菜单（复制/粘贴/全选）。

### 5.2 Live2D 角色引擎

```
Live2DCanvas (React)
  └─ Live2DController   WebGL 上下文、渲染循环、缩放/偏移
       └─ Live2DModel   CubismUserModel，资源加载、动作/表情
```

| 能力 | 实现 |
|------|------|
| 模型加载 | 内置仅 **Hiyori**（SDK 示例）；或用户本地目录（`dfmodel://local/...`） |
| 鼠标/光标跟随 | 全局光标轮询 → `setDraggingFromScreen` |
| 待机动作 | 模型内 Idle motion 自动播放 |
| 随机动作 / 表情 | IPC `live2d:command`、设置页按钮 |
| 拟人化反应 | 聊天窗 `notifyLive2D` → `react:*` 命令；与模型可用表情求交 |
| 缩放 | `modelScale`，投影矩阵 scale |
| 位置偏移 | `modelOffsetX/Y`（像素，相对窗口中心） |

SDK 源码：`src/live2d/framework/`（别名 `@framework`），业务代码在 `src/live2d/`。

**拟人化反应**（`src/shared/live2dReactions.ts`）：

聊天窗在发送 / 流式完成 / 出错时调用 `notifyLive2DIfReactive`（受 `live2dReactive` 开关控制），经 IPC `live2d:command` 转发至主窗 `Live2DCanvas`。命令格式：`react:<reaction>` 或 `react:replyDone:<urlencodedText>`。

| 聊天事件 | Reaction | 候选表情（按优先级，需模型支持） |
|----------|----------|---------------------------|
| 用户发出消息 | `userSend` | 呆呆、麦克风 |
| 等待 / 流式生成中 | `thinking` | 麦克风、麦克风小熊 |
| 正常完成 | `replyDone` | 星星、爱心、脸红（可按回复关键词微调） |
| 请求失败 | `replyError` | 哭哭、问号 |
| 打开聊天窗 | `chatOpen` | 星星 |

`Live2DController.applyReaction` 用 `getExpressionNames()` 与当前模型表情列表求交；无匹配时 fallback 随机动作。开启拟人化时，`Live2DCanvas` **关闭** 8 秒随机换表情定时器。

**模型来源**（`electron/live2dService.cjs` + `src/shared/live2dPaths.ts`）：

| 类型 | settings.modelPath 示例 | 加载方式 |
|------|-------------------------|----------|
| 内置 | `/models/Hiyori/Hiyori.model3.json`（唯一内置，Live2D SDK 示例） | Vite / `dist` HTTP 相对路径 |
| 本地 | `/Users/you/Models/MyModel/MyModel.model3.json` | 主进程 `dfmodel://local/...` 自定义协议 |

设置页「浏览本地目录…」会打开文件夹选择器，在目录内查找 `*.model3.json`（优先 `{目录名}.model3.json`），写入 `customModels` 并设为当前模型。资源**不复制**，直接从所选路径读取。

### 5.3 AI 对话与智能体（多智能体）

**多智能体模型**（参考 cherry-studio）：`settings.agents: AgentConfig[]` 数据层，智能体取代全局单一 `agent` 配置：

- **内置智能体**（`src/shared/agent.ts`）：个人助手「小雅」（`personal-assistant`）是聊天和主机连接对话的默认助手；`builtinRole` 标记内置，无删除入口。旧 `terminal-assistant` / `host-assistant` 配置在启动时丢弃，已有会话的 `agentId` 改绑到默认助手
- **模型纯 agent 级**：每个智能体独立 `providerId`/`modelName`/`soul`/`user`/`disabledToolIds`/`mcpServerIds`/`enabledSkillIds`/`knowledgeBaseIds`/`maxTurns`/`envVars`/`reasoningEffort`；`sessionModel`（会话锁模型）链路已删除
- **chatMode 会话级**：`ChatTopic.chatMode` 持久化在会话上（agent 默认值作初值），`chat:topics:updateMeta` 修改；发送时 `{...agent, chatMode: topic.chatMode}` 合成生效配置
- **迁移**（`settings.ts migrateLegacyAgentSettings`）：旧 `settings.agent` → 个人助手；soul/provider/model/disabledToolIds/mcp/skills/maxTurns/envVars/reasoningEffort/chatMode 继承到个人助手；`finalizeSettings` 保证小雅补齐、丢掉旧终端/主机助手、id 去重、legacy 字段清除
- **AgentSettingsModal**（`src/components/agents/`）：弹窗式编辑（无保存按钮，patch 即写 settings），creating 模式首次 patch 时 materialize 新 uuid；基础/工具/技能/MCP/知识库/高级六分节

**智能体运行时**

主进程通过 `ai:stream_open` 按 agent ID 获取模型配置，构建提示词并加载工具。Pi Coding Agent 在本地聊天和绑定终端的主机对话中执行模型工具循环。

`electron/ai/piMessages.cjs` 把 renderer 的消息、内嵌图片和历史工具调用直接转换为 Pi 消息。补充消息在入队前校验附件，注入时转换成同一格式。

```text
Renderer (ChatPage)
  openAgentStream → ai:stream_open
  attachTopicStream → ai:stream_attach（关窗重连时回放 legacyEvents）
  abortTopicStream  → ai:stream_abort

Main (aiStreamService.cjs)
  AiStreamManager.startStream（后台执行，按 topicId 单飞）
  → createPiAgentStream → Pi AgentSession
  → chunkBridge → chat:stream:chunk / agent:stream:tool / chat:stream:done

```

| topicId 来源 | 场景 |
|--------------|------|
| Chat 会话 `topicId` | `ChatPage` 多会话 |
| 绑定终端的 Chat 会话 `topicId` | 连接主机后左侧对话，请求带 `terminalSessionId` |

同 topic 已有流时 `ai:stream_open` 返回 `{ mode: 'blocked' }`。

流结束 30 秒后释放回放缓存。期间重新挂接不会延长缓存时间，仍在查看话题的窗口可继续接收待发送队列更新。每个聊天面板缓存最近 8 个可从磁盘完整恢复的后台话题，保留当前话题、运行中的任务、待审批项、草稿和未完整保存的内容。

切换工作区或隐藏窗口会保留终端。整页重载、渲染进程退出或窗口销毁时，主进程清理旧页面的订阅、PTY 和 SSH 会话。渲染进程崩溃或内存耗尽后，聊天窗口每分钟最多自动重载一次，恢复时不重发终端命令。

主进程将 topic 元数据、聊天视图、持久化 Pi JSONL、工具结果与待发送队列存放在 `userData/pi-chat/`。Pi 会话提供模型上下文，旧聊天目录在升级后退出读取路径。每个 topic 的补充消息在当前工具回合结束后排入 Pi steering 队列，共用 requestId 与轮数预算。达到上限或请求中断时，尚未交给 Pi 的消息继续等待。

三个 agent 界面均显示可撤回的待处理消息；审批和提问不会因补充而解除等待。`agent:stream:input` 在 step 边界插入正式用户消息，共享 hook 先 flush 旧 chunk，再更新会话。attach 回放前绑定 requestId，避免恢复时漏掉补充或将其路由到其他主机面板。重启后不自动执行；终端抽屉为含补充的标签保存恢复上下文，需先手动重连终端，再继续处理；重建终端时不重放 launchCommand。


内嵌浏览器通过 Electron 已绑定的 webview 调用 Puppeteer 的键盘与鼠标设备，覆盖文本输入、按键和悬停。DesktopFairy 管理网页快照、元素校验、对话框、暂停和继续。

**浏览器快照**：Chromium 无障碍树给出已枚举元素的名称和角色。浏览器通过隔离世界的 DOM 引用关联节点，并按已获同源访问权限的文档读取。密码值、跨域框架和封闭 Shadow DOM 仍受现有快照边界约束，操作前重新校验 Chromium 名称及角色。

**内置浏览器弹窗**：`ChatBrowserPane` 先以 `about:blank` 挂接 webview，主进程 `browser:register` 在 agent 控制的标签中完成 CDP 监听后才加载目标 URL，覆盖新标签 onload 弹窗。`BrowserAutomation.observeOperation` 同时观察导航和元素操作；弹窗出现时先返回 `dialog`，原操作保持登记，模型通过 `browser_act { action: 'dialog', accept, promptText? }` 明确回答后再读取页面，不能靠重复点击或按键解除。连续弹窗逐个返回决定，关闭命令失败保留当前决定；断开重连需等待同一 guest 的旧 CDP 清理完成，旧清理不能释放新一代操作锁。

**配置模型**（`src/shared/providers.ts` + `settings.ts`）：

```ts
interface LlmProvider {
  id: string;
  name: string;
  type: 'openai' | 'ollama';
  apiHost: string;
  apiKey: string;
  enabled: boolean;
  isSystem: boolean;
  models: string[];
}
```

- 内置 Provider：OpenAI、Ollama
- 支持添加自定义 Provider（类型二选一）
- 设置页：API Host、Key（Ollama 可空）、管理模型、**检测连接**（`chat:check`，探测模型列表接口，免模型、不消耗 tokens）

**智能体系统提示词**（主进程 `buildAgentSystemPrompt()` in `agentService.cjs`）：

组装顺序：`soul` → skills block → 工具指引 → UpdateProfile 引导 → chat-mode suffix

- **`soul`**（SOUL.md）：智能体人格、用途、执行规则。智能体设置弹窗可编辑，有恢复默认按钮
- **`UpdateProfile` 工具**：仅编辑智能体的系统提示词。审批模式下需确认
- **`mergeSystemMessage`**：主进程剥离渲染端传入的 system 消息，替换为主进程构建的完整提示词

**对话模式**（会话级，`ChatTopic.chatMode`，agent 默认值作初值）：

| 模式 | 工具审批 | 说明 |
|------|---------|------|
| 审批模式 `normal` | 默认 | 读操作可直接执行，文件修改、命令执行及网页交互需确认 |
| 智能模式 `smart` | 决策模型评估本地 bash、SSH、交互终端的完整命令和低风险本地写入 | 仅在整条命令低风险且只读的置信度达到 0.9 时直接执行。sudo、首次跨主机、终端有待提交输入或判断不明确时需人工审批。 |
| 只读模式 `plan` | 只读工具 | 按工具和动作白名单读取，跳过 MCP 和 Pi 扩展加载 |
| 自动模式 `full-auto` | 所有已启用工具自动批准 | 仍校验目标身份、执行环境和凭据 |

智能模式将执行环境类型和完整命令提交给决策模型，统一评估管道、重定向、命令替换和多步操作。通过后沿用原工具和当前账号在目标环境执行，执行前再次检查会话和主机绑定。模型判断可能出错，命令具有当前账号的实际权限。决策请求超时或响应无效时，本次任务回退到审批模式。

本地聊天和绑定终端的主机对话通过输入栏选择器（`ChatModeSelector`）设置 topic 模式。「本次始终允许」只切换当前 requestId 的模式，流重连时可恢复。

**快捷指令**（`src/shared/slashCommands.ts` + `SlashCommandMenu`）：

输入 `/` 唤出面板，所有后端（助手和模型）均可用：

| 指令 | 说明 |
|------|------|
| `/compact` | 主进程调用 Pi 手动压缩，摘要写入活动会话分支 |
| `/<skill-id>` | 补全到输入框，用户可追加说明后发送；`handleSend` 解析前缀并注入 skill 调用指令 |

**ChatPage**（`src/pages/ChatPage.tsx`）：

- 智能体模式：`IpcChatTransport.openAgentStream`，监听 `chat:stream:*` / `agent:stream:tool`；`attachTopicStream` 重连并回放 `legacyEvents`
- 中断：`abortTopicStream` + `agent:abort`；删除 topic 时同样 abort
- **上下文清除**：插入 `type: 'clear'` 标记，将标记 ID 传给主进程，Pi 会话从新的分支根开始。
- **AI 压缩上下文**：Pi 自动管理活动分支的上下文预算，`/compact` 通过 `compact: true` 调用 `AgentSession.compact()`。
- **多会话**：侧边栏 `AgentChatSidebar` 上区为 agent 列表（`getChatAgents`）、下区 `TopicSidebar` 按 `topic.agentId` 过滤；删除 agent 级联删除其 topics
- **API 上下文预算**：Pi 按配置的模型窗口保留近期消息并压缩较长的会话。新建分支可用界面历史初始化，持久化后通过 Pi 会话续聊。
- **附件**：文本嵌入消息 / 图片 multimodal

**压缩策略与恢复**：

- `electron/ai/contextWindows.json` 为 renderer 和 main 共用的模型窗口估计；默认在 80% 窗口处压缩，预留 20% 给输出（输出上限最多 16k）。计入实际 system prompt、工具定义、工具参数、结果和执行中注入的消息，并用最近一个成功模型步骤的 input usage 校准估算；累计账单不当作当前占用。
- 优先保留最近两个 user 轮次，目标预算最多 12k tokens。内容过大时改用完整 tool-call/result 边界切分，保留最新 user 要求；旧历史生成「目标、用户要求与约束、关键决定、已完成工作、进行中与阻塞、下一步、关键证据」摘要。旧工具长输出先保留头尾，再分段合并历史，不先丢弃旧 user 要求。最新输入本身过大或固定开销占满窗口时明确失败。
- 摘要调用不传工具，空结果、截断、失败及取消均不提交 checkpoint；手动摘要若反而增大上下文，也保留原文。摘要请求自身超窗会缩小当前分段后有界重试。普通执行遇到上下文超限且被拒步骤尚无输出时，最多压缩恢复一次，从现有 ledger 续跑，不重复已完成工具。
- `ContextCheckpoint`（`src/shared/contextCheckpoint.ts`）保存在 `type: 'clear'` 标记上，记录版本、摘要、完整保留窗口、覆盖/保留消息数和压缩前后估算。`filterAfterContextClear` 重建 checkpoint + 后续新消息；普通 clear 仍清空模型上下文。保存/读取同时支持 main 与 renderer 的 normalizer。存储限制优先淘汰 checkpoint 之前的展示历史，不拆散 active window；active window 单独超过存储软上限时完整保留。
- checkpoint 使用现有 legacy 事件回放，按 ID 幂等提交；手动请求的 done 带 `isCompact`，重连不依赖 renderer 临时 ref 判定。后续推理文本、错误及工具行写入新边界之后。

**ChatInputBar**（`src/components/chat/ChatInputBar.tsx`）：

- 工具栏：上传文件、截图、清除上下文、压缩上下文、清空消息、模式选择器
- 快捷指令面板（`/` 触发，键盘导航）
- 拖拽/粘贴本地文件、Enter 发送

模型选择器已移除——模型纯 agent 级，在各智能体设置的 AgentSettingsModal 中配置。

### 5.4 智能体工具与技能

**内置工具**（`electron/agentBuiltinCatalog.cjs` + `agentBuiltinExecutors.cjs`）：

| 工具 | 类别 | 审批 | 说明 |
|------|------|------|------|
| bash | Shell | 确认 | Pi Shell 工具。timeout 单位为秒，默认 300，0 表示不限时，上限 3600 |
| Terminal | Shell | 确认 | 在当前终端标签执行。Pi `bash` 处理工具结果，DesktopFairy 将命令发往已绑定的本地或 SSH PTY |
| read / ls | 文件 | 自动 | Pi 文件和图片读取、目录列表 |
| write / edit | 文件 | 确认 | Pi 写文件与精确文本替换，应用数据目录禁止写入 |
| find / grep | 搜索 | 自动 | Pi 文件名和内容搜索 |
| WebFetch / WebSearch | 网络 | 按会话策略 | Pi Web Core 的页面抓取与搜索；绑定 MCP Fetch 时隐藏 WebFetch |
| todo | 编排 | 自动 | Pi 官方待办扩展，状态随话题会话保存 |
| Skills | 上下文 | load 自动；install/remove 确认 | 技能加载与管理 |
| ssh_exec / ssh_hosts | Shell | 确认 / list 只读 | 在已保存 SSH 主机上执行一次性命令 / 管理已保存主机（凭据只引用 credentialId）；主机对话中缺省 hostId=对话所属主机 |
| ssh_read / ssh_glob / ssh_grep / ssh_write / ssh_edit / ssh_cwd | 文件（主机对话） | 读取/搜索自动，写入/编辑/切目录确认 | SFTP 远程文件六件套；相对路径基于对话 cwd；非自动模式下跨主机首次需用户确认 |
| browser_tabs / browser_navigate / browser_snapshot / browser_act | 浏览器 | 审批模式下网页交互须确认，只读模式仅开放读取 | Chromium CDP 和 Puppeteer 操作 Electron 内嵌标签页；应用维护标签页、快照引用和人工接管 |
| read_tool_result / search_tool_result | 工具结果 | 自动 | 依据当前话题的结果 ID 补读或用 SQLite FTS5 检索，返回原文字符位置 |
| AskUserQuestion / UpdateProfile / McpManager | 应用交互与设置 | 按操作 | 聊天询问卡、系统提示词和 DesktopFairy MCP 配置 |

本地文件与 Shell 工具直接采用 Pi SDK 的参数和执行逻辑。DesktopFairy 负责工具开关、审批、停止和写入边界。已保存的 `glob` 开关映射到 `find`。SSH 命令通过 Pi `bash` 调用现有 SSH 传输。远程文件读取、写入、编辑与路径查找通过 Pi SDK 及 SFTP 实现，glob 使用 picomatch 匹配路径。内容搜索分批暂存远程文件，由 Pi 的 ripgrep 在本地搜索并清理临时目录。SSH 操作沿用主机绑定的工作目录与审批。

网页工具在独立 worker 内加载固定版本的 Pi Web Core，应用负责搜索供应商配置、结果卡、引用和长文补读。设置支持 DuckDuckGo、Brave、Tavily 和 SearXNG。Pi 的 `todo` 扩展沿用已保存的 `TodoWrite` 开关。

**工具开关**：每个 agent 单套工具偏好（`toolOverrides` / 旧 `disabledToolIds`）。场景强制规则在 `getEnabledAgentBuiltinTools(agent, context)` 上层叠加——无绑定交互终端时禁 `Terminal`；绑定终端后开放 `Terminal`，继承所选智能体的本地文件工具，禁 `bash`，命令走 `Terminal`。普通对话默认开放 `bash`。`ssh_*` 在各场景默认开放。设置面板以「场景强制」徽章展示。

**主机连接**（默认使用当前助手，可在连接时另选）：连接本机或远程主机时，工作区同时打开左侧对话和右侧终端。对话写入 `ChatTopic.terminalTabId`，发送时带上该终端的 `terminalSessionId`，环境按绑定终端解析，`Terminal` 操作当前会话。已绑定终端的对话会显示当前主机信息：本机显示「本机」，远程主机显示名称和 `user@host`。所选智能体仅绑定本次对话，不更改全局默认助手。`electron/hostConversationService.cjs` 仍提供主机运行时：跨主机授权、`ssh_hosts` 变更、SFTP 与一次性远程命令。旧的独立主机对话和终端抽屉不再作为入口。

**技能系统**（`electron/agentSkillService.cjs`）：

- 技能目录：`~/.agents/skills/<skill-id>/SKILL.md`（YAML frontmatter + markdown body）
- 内置技能：`find-skills`（发现并安装技能）、`skill-creator`（创建技能），受保护不可删除
- `agent:skills:scan` IPC 返回技能列表（id / name / description / folderName / isBuiltin）
- `agent:skills:import_directory`：系统选目录对话框，校验 `SKILL.md` 后复制到全局技能目录
- Pi SDK 按启用列表加载明确的 `SKILL.md` 路径并生成技能目录。本地对话按需使用 Pi 的读取工具，终端和主机对话可用 `Skills`（action=load）读取本地技能。用户为本轮选择的技能在请求开始前校验并注入正文。
- 未开启的技能不进上下文，只能由用户 `/skill-id` 在当次请求临时启用
- `Skills` 工具支持 load / list / search / install / remove / init / register。搜索与安装由 Vercel Skills SDK 执行，安装写入 Pi 的全局技能目录。安装与删除继续使用应用的审批规则。
- 导入、安装、注册不会自动打开设置开关

**Pi 插件**

- 首页左侧上方的「Pi 插件」打开独立工作区标签页。通过 Pi 的 `DefaultPackageManager` 安装 npm 和 HTTPS Git 包，也可登记本地文件和目录。扩展安装后处于停用状态，启用后在后续本地聊天会话加载。
- 随附的「共享记忆」默认启用。主进程用 `pi-memory` 为每次请求加载可见内容，长期记忆与回收站保存在本机 `pi-chat/plugins/pi-memory/library.md`。本地对话默认写入全局，终端对话默认写入当前主机。原 `preferences.json` 有内容时会一次性导入，保留原文件并默认关闭主机读取全局记忆。
- 按智能体 ID、对话绑定的项目 ID、主机 ID 和连接指纹筛选后，再把选中的记忆交给模型。可在对话标题栏绑定项目。保存前默认确认，主机对话扩大共享范围时始终确认。计划模式和多主机任务只读，多主机任务不加载任一主机的专属记忆。回收站内容不再参与新请求，已经发送的历史消息不会被改写。
- `memory_read` 的正文仅在当前请求中交给模型。Pi 打开历史分支时会遮蔽旧记忆工具参数和结果，后续对话和压缩都使用处理后的上下文。历史引用卡按最新作用范围过滤。用户和助手已经写入普通聊天消息的文字仍会保留。
- 可手动运行 `node_modules/.bin/electron scripts/smoke-pi-memory-electron.cjs` 验证共享范围。追加 `--tools` 可验证工具调用和同一对话中途变更权限。这两种测试都使用默认助手配置的真实模型，会产生 API 用量。对话、记忆库和回环 SSH 连接均为临时测试数据。
- 用户扩展的工具调用走现有审批。Pi 的 `select`、`confirm` 和 `input` 使用聊天问答卡，可随请求停止。

**MCP 服务器**（`electron/ai/piMcp.cjs` + `mcpServerService.cjs`）：

- Pi 内置 MCP 负责当前智能体已绑定服务器的工具发现、调用和结果处理。DesktopFairy 复用设置中保存的 stdio / HTTP / SSE 连接，维护工具开关、日志和审批。
- 每个话题复用独立的 Pi MCP 会话，聊天请求结束后保留连接。话题删除、服务停用或配置修改会关闭相关连接。
- 直连工具通过 \`mcp__<server>__<tool>\` 注册。审批期间配置改变或服务器停用时，已提出的操作需要重新发起。
- 搜索和抓取由 Pi Web Core 提供，搜索提供商为 DuckDuckGo、Tavily、Brave 和 SearXNG。

### 5.5 划词助手

主进程 `electron/selectionService.cjs` + `selection-hook`：

| 配置项 | 说明 |
|--------|------|
| `selectionTriggerMode` | `shortcut` 快捷键 / `auto` 选中后自动弹出 |
| `selectionShortcut` | 快捷键模式下的组合键 |
| `selectionAutoSend` | 从工具栏进聊天是否自动发送 |
| `selectionMaxLength` | 超过长度不弹工具栏（默认 500） |
| `selectionActions` | 询问、翻译、解释、总结、搜索、复制等 |

**TipView** 小窗：`tipWindow.cjs` 定位，动作通过 `open_chat_with_payload` 预填聊天。

macOS 自动模式需辅助功能权限（`selection:check_accessibility`）。

### 5.6 文件与附件

`electron/fileService.cjs`：

- `file:select` — 多选文件对话框
- `file:read` / `file:stat_path` — 读文本或图片 base64

### 5.7 区域截图

`electron/screenshotService.cjs`（仅 macOS）：

1. 短暂 `hide()` 主窗与聊天窗，避免截进 Live2D / 聊天 UI
2. `screencapture -i -x` 区域框选（Esc 取消）
3. PNG 写入 `temp/desktopfairy-screenshots/`
4. 恢复窗口可见性，返回 `ChatAttachment`（`kind: 'image'`）

触发：`screenshot:capture_to_chat`（托盘菜单、聊天输入栏相机按钮）→ 打开聊天窗 → `chat:prefill { attachments }`。仅预填附件，不自动发送。首次使用可能需 **系统设置 → 隐私与安全性 → 屏幕录制** 授权。

### 5.8 配置持久化

| 存储 | 位置 | 用途 |
|------|------|------|
| localStorage | `da_settings` | Renderer 读写（聊天、设置 UI） |
| 磁盘 JSON | `userData/da_settings.json` | `settings:sync` 写入；启动时优先读取 |
| 磁盘 JSON | `userData/da_chat.json` | 单会话持久化（兼容旧版） |
| 磁盘 JSON | `userData/chat-sessions/` | 多会话持久化，按 topicId 分文件 |

设置变更时：`saveSettings` → `settings:sync` → 主进程写盘 + `settings:updated` 推送到所有窗口。

**竞态注意**：`ChatPage` 和 `SettingsPage` 同时监听 `settings:updated`。`SettingsPage` 用 `JSON.stringify` 比较避免内容相同时的不必要重渲染，防止无限循环。

---

## 6. IPC 一览

**调用**（`window.electronAPI.invoke`，见 `preload.cjs` 白名单）：

| 通道 | 说明 |
|------|------|
| **窗口** | |
| `show_main_window` / `hide_main_window` | 显示/隐藏 Live2D 主窗 |
| `resize_main_window` | `{ width, height }` |
| `reapply_window_float` | 重新断言 macOS 置顶 |
| `toggle_click_through` | 点击穿透 |
| `open_chat_window` / `open_settings_window` | 打开聊天壳（可切 Tab） |
| `open_chat_with_text` / `open_chat_with_payload` | 预填聊天 `{ text?, autoSend?, attachments? }` |
| `window:get_size` / `window:set_size` | 当前窗尺寸 |
| `window:get_position` / `window:set_position` | 当前窗位置 |
| `screen:get_cursor_point` | 全局光标（Live2D 跟随） |
| **聊天** | |
| `pi:memory` | 管理共享记忆、作用范围、项目绑定与回收站 |
| `pi:extensions:pick` / `install` | 选择本地 Pi 扩展或通过 Pi SDK 安装 npm / HTTPS Git 包 |
| `chat:session:load` / `chat:session:save` | 单会话 JSON 读写 |
| `chat:topics:list` / `create` / `delete` / `rename` | 多会话管理；create 接收 `{ name, agentId, chatMode, knowledgeBaseIds, hostId?, origin?, terminalTabId? }`（`terminalTabId` 时创建绑定终端的对话）；list 接收 `{ scope: 'chat' | 'host' }` |
| `chat:topics:updateMeta` | `{ topicId, chatMode?, knowledgeBaseIds? }` — 会话级元数据更新；`host` 字段（授权/cwd）不可经此修改 |
| `chat:topics:setActive` | `{ topicId, scope: 'chat' | 'host' }` — host scope 写 `activeHostId` |
| `chat:list_models` | `{ apiHost, apiKey, providerType }` |
| `chat:check` | 连通性检测 |
| **智能体** | |
| `ai:stream_open` | `{ topicId, requestId, messages, agentConfig, apiConfig, terminalSessionId? }` → `{ mode, requestId }` |
| `ai:stream_attach` | `{ topicId }` → `{ attached, legacyEvents, inputs, status?, requestId?, taskAuto? }` |
| `ai:stream_enqueue` | `{ topicId, requestId, input: { message, apiMessage } }` → `{ mode: 'queued' \| 'inactive', items? }` |
| `ai:stream_withdraw` | `{ topicId, messageId }` → `{ message }`；仅待处理项可撤回 |
| `ai:stream_inputs` / `ai:stream_inputs_clear` | `{ topicId }` — 查询 / 清空补充存档 |
| `ai:stream_detach` | `{ topicId }` |
| `ai:stream_abort` | `{ topicId?, requestId? }` |
| `agent:abort` | `{ requestId }` — 同时尝试 abort 对应 ai stream |
| `agent:tool:approve` | `{ topicId, requestId, approvalId, approved }`，仅接受当前请求已挂接窗口的明确布尔决定 |
| `agent:tool:answer` | `{ topicId, requestId, answerId, answers }`，按同一窗口和请求规则校验 |
| `ai:tool:allow_for_task` | `{ requestId, topicId, approvalId }` → `boolean`，成功时推送 `agent:stream:task_auto` |
| `agent:skills:scan` / `agent:skills:open_dir` / `agent:skills:import_directory` | 技能扫描 / 打开根目录 / 选目录导入（须含 SKILL.md） |
| `agent:avatar:select` / `agent:avatar:resolve` | 智能体头像；select 接收 `agentId`，存 `agent-avatar/<safeId><ext>` |
| **设置** | |
| `settings:sync` | 全量 settings 对象写盘并广播 |
| `get_shortcut` / `set_shortcut` | 划词快捷键 |
| **Live2D** | |
| `live2d:list_models` / `live2d:switch_model` | 扫描/切换模型（内置 + customModels） |
| `live2d:command` | `random_motion` / `next_expression` / `react:<reaction>` |
| `live2d:inspect_model` | 返回 expressions / motionGroups |
| `live2d:select_model_dir` | 选择本地模型目录，返回 `*.model3.json` 绝对路径 |
| **划词** | |
| `selection:copy` / `selection:open_url` | 复制 / 打开 URL |
| `selection:resize_tip` | Tip 窗尺寸 |
| `selection:check_accessibility` / `selection:prompt_accessibility` | macOS 权限 |
| **文件** | |
| `file:select` / `file:read` / `file:stat_path` | 附件 |
| **截图** | |
| `screenshot:capture` | 区域截图，返回 `ChatAttachment \| null` |
| `screenshot:capture_to_chat` | 截图后打开聊天并 `chat:prefill` 附件 |
| **MCP** | |
| `mcp:servers:list` / `add` / `update` / `delete` / `test` | MCP 服务器管理 |
| **网络搜索** | |
| `websearch:test` | 测试搜索配置 |
| `quit_app` | 退出 |

**事件**（main → renderer）：

| 事件 | 说明 |
|------|------|
| `agent:input:updated` / `agent:stream:input` | 待处理队列快照 / step 边界正式注入的用户消息 |
| `chat:stream:chunk` / `done` / `error` | 流式对话（普通 + 智能体共用） |
| `agent:stream:tool` | 智能体工具调用进度（审批、running、done/error） |
| `ai:stream:chunk` / `done` / `error` | 主进程流事件（可选订阅；UI 主要听 legacy 事件） |
| `chat:prefill` | 预填文本 / 附件（划词、截图） |
| `chat:navigate` | `chat` \| `settings` |
| `settings:updated` | 配置变更（全量 settings 广播） |
| `main-window:layout-changed` | 主窗布局（缩放/偏移） |
| `live2d:command` / `live2d:switch_model` | Live2D 控制 |

---

## 7. 目录结构（实际）

```text
electron/
  main.cjs                  # 主进程：窗口、IPC、聊天 HTTP、托盘、菜单
  preload.cjs               # contextBridge 白名单
  aiStreamService.cjs       # ai:stream_* IPC、topic 级 Agent 流
  ai/
    piAgent.cjs             # Pi AgentSession，流事件与工具审批
    piSessionHistory.cjs    # 持久会话、重新编辑与清空上下文
    providerModel.cjs       # Provider 地址规范化
    messages.cjs            # OpenAI 消息 → CoreMessage[]
    buildToolSet.cjs        # function defs → DesktopFairy 工具执行器
    chunkBridge.cjs         # UIMessageChunk → legacy IPC + tool ledger
    agentStreamShared.cjs   # 共享 buildAgentToolDeps
    topicBroadcast.cjs      # 多窗口广播 + MCP abort 包装
    streamManager/
      AiStreamManager.cjs   # attach/detach、grace、idle timeout、MCP callId
      pipeStreamLoop.cjs    # ReadableStream 消费循环
  agentService.cjs          # buildAgentSystemPrompt、agent:abort / websearch:test
  agentTools.cjs            # 工具执行路由 + 审批
  agentBuiltinCatalog.cjs   # 内置工具定义、参数 schema、审批模式
  agentBuiltinExecutors.cjs # 内置工具执行器（WebSearch/UpdateProfile/Terminal/SSH 等）
  agentBuiltinFsUtils.cjs   # SSH 文件工具路径选择器解析与格式化
  bashTimeout.cjs           # bash timeout 解析（秒语义：默认 300、0 禁用、clamp 1..3600）
  mcpToolArgs.cjs           # MCP fetch max_length 注入
  agentSkillService.cjs     # 技能扫描、Skills 工具、skills.sh 市场
  agentToolApproval.cjs     # 工具审批流程
  builtinSkills.cjs         # 内置技能安装器
  mcpServerService.cjs      # MCP 服务器配置管理
  webSearchProviders.cjs    # 网络搜索 Provider 规范化
  chatSessionService.cjs    # 多会话持久化
  chatWindowPosition.cjs    # 聊天窗定位
  selectionService.cjs      # 划词 hook 生命周期
  selectionPosition.cjs     # Tip 窗定位
  tipWindow.cjs             # Tip BrowserWindow
  selectionConfig.cjs       # 黑名单/微调列表
  fileService.cjs           # 文件选择与读取
  screenshotService.cjs     # macOS 区域截图
  live2dService.cjs         # Live2D 模型扫描、dfmodel 协议、目录选择

src/
  App.tsx                   # ?window= 路由
  pages/
    MainView.tsx            # Live2D 主窗
    ChatApp.tsx             # 聊天+设置壳（Tab keep-alive）
    ChatPage.tsx            # 智能体对话页（会话、AgentSettingsModal 由 ChatApp 挂载）
    SettingsPage.tsx        # 设置侧栏
    TerminalPage.tsx        # 终端页（含 AI 助手设置入口）
    TipView.tsx             # 划词工具栏
  components/
    Live2DCanvas.tsx
    ModelSelector.tsx
    Tooltip.tsx
    agents/
      AgentSettingsModal.tsx  # 新建与编辑共用的智能体设置弹窗（六分节、patch 即写）
      AgentOpsHost.tsx        # 新建/设置/复制/删除，承接左侧导航右键
    chat/
      AgentChatSidebar.tsx   # agent 列表 + 会话分组侧栏
      AgentContextMenu.tsx   # agent 右键菜单（新对话/重命名/设置/复制/删除）
      ChatInputBar.tsx      # 输入栏（工具栏、快捷指令；无模型选择）
      ChatMarkdown.tsx
      ChatModeSelector.tsx  # 对话模式弹出选择器
      SlashCommandMenu.tsx  # 快捷指令弹出面板
      TopicSidebar.tsx      # 会话列表（按 agentId 过滤后传入）
      AttachmentPreview.tsx
      ToolCallBubble.tsx
      agentTools/           # 智能体工具渲染组件
    settings/
      agent/                # 智能体设置子组件（AgentSettingsModal 内复用）
        AgentBasicSection.tsx
        AgentPromptSection.tsx   # 系统提示词编辑与预览
        AgentToolsSection.tsx    # 工具/MCP 面板（context 强制规则）
        AgentAdvancedSection.tsx
  live2d/
    Live2DController.ts
    Live2DModel.ts
    framework/              # Cubism SDK（勿改）
  shared/
    settings.ts             # AppSettings、load/save、迁移
    providers.ts            # LlmProvider、URL 工具、系统预设
    agent.ts                # AgentConfig、normalize、工具目录
    ai/stream.ts            # ToolTerminalState、AiStreamOpenRequest
    agentBuiltinTools.ts    # 内置工具定义（renderer 端镜像）
    agentSettingsSections.ts
    agentAvatar.ts
    chatMode.ts             # ChatMode 类型、模式卡片
    agentSession.ts         # 智能体会话状态机（chunk/done/error/tool/compact 转移）
    chatMessages.ts         # 上下文过滤、API 消息构建、trimMessagesForApi
    chatSession.ts          # ChatSession 类型、多会话
    chatAttachments.ts
    slashCommands.ts        # SlashCommand 类型、内置命令、解析
    live2dReactions.ts      # 聊天→Live2D 反应映射
    live2dPaths.ts          # bundled/local 路径判定与 dfmodel URL
    selectionActions.ts
    webSearch.ts            # 网络搜索配置类型
  hooks/
    useAgentChatSession.ts  # 智能体会话 React hook（IPC 订阅、requestId 路由、attach 回放）
  services/
    aiTransport/
      IpcChatTransport.ts  # openAgentStream、attach、replay、abort
  electron.d.ts

resources/
  agent-skills/             # 内置技能资源（find-skills, skill-creator）

public/
  models/                   # Live2D 模型资源
  shaders/                  # WebGL shader
```

---

### 智能体选择与运行环境

连接弹窗仅在有多个智能体时显示选择器，默认选中当前助手（`activeChatAgentId`，缺省为小雅）。`connectHostWorkspace` 对本机、已保存的 SSH 主机和快速连接使用相同流程。新对话保存所选智能体的 ID、执行模式和知识库，左侧对话绑定右侧终端。恢复已有对话沿用原智能体。主进程的 `agentEnvironment.cjs` 从 topic 的 `terminalTabId` 或属于请求窗口的有效 session 解析环境；本机 PTY 和 SSH 会话都使用绑定终端场景 `terminal`。`ai:stream_open` 使用该逻辑，不再根据助手角色判断远程环境。场景差异由系统提示词注入操作规则和环境信息，人格仍用该助手自己的 SOUL。绑定终端的对话里，用户说的「本机」默认指当前绑定主机；没有绑定主机的对话里，「本机」默认指安装 DesktopFairy 的这台电脑。

`agentEnvironmentPolicy.json` 是 renderer 与 main 共用的工具能力表：普通对话和终端页本机对话开放本地文件工具和 `bash`，禁用 `Terminal`；绑定终端继承所选智能体工具，通过 `Terminal` 操作交互会话，并禁用 `bash`；旧主机对话兼容路径禁用本机文件工具、`bash` 和 `Terminal`，开放 `ssh_*` 与 `McpManager`。`ssh_*` 在各场景默认开放。`toolOverrides` 的缺省/true/false 表示环境默认/启用/禁用，不能突破环境或只读模式的限制。MCP、技能和知识库配置在各入口共用。

执行模式包括审批模式、智能模式、只读模式和自动模式。只读模式按工具及操作白名单执行，跳过 MCP 和 Pi 扩展加载。审批模式和智能模式的工具审批卡均提供「本次始终允许」，只把当前运行中的 requestId 切到自动模式，可随流重连恢复，任务结束后回到会话原模式。两种自动模式都批准 Pi 扩展、sudo、子 Shell 和明确的跨主机操作。切换时一并批准同一请求中等待审批的工具。自动批准不会为后续请求保存新的主机授权。目标不明确时不执行，密码和验证码仍由用户提供。

绑定终端时，当前目标的命令只通过 `Terminal` 发往原会话。`resolveTerminalRuntime` 按保存的 ID 及实际地址和端口拦截同目标 `ssh_exec`，拒绝混合选机请求。独立 SSH 命令必须明确指定其他主机，并在本轮首次使用该目标时确认。主机授权和独立工作目录仍按原会话保存，不能代替本轮目标确认。审批及写入前会复核终端和用户输入，接管、拒绝或执行结果未知后禁止本轮替代执行。未绑定终端的主机对话和本机聊天继续使用各自原有工具。

绑定终端的对话可通过 `terminal_context` 读取当前终端输出。选中终端文本后可加入左侧对话输入栏。

`terminal_context` 只在已绑定且开启上下文的终端请求中开放，只读模式也可使用。它通过拥有终端的窗口读取当前视口或近期输出，支持同一任务内读取增量。需要执行命令时使用 `Terminal` 和现有审批。zsh/bash 集成会记录最近命令、最近失败、工作目录、退出码和有限的输出。Bash 的复合命令记录首个执行片段和整条输入的退出码。SSH 会话有命令标记时提供命令记录，否则可读取屏幕和近期输出，退出码为未知。

**桌面与终端双向引用**　桌面回复的「在终端继续…」可选择已有终端，或新建连接并预选来源智能体。终端回复、选区和命令块通过「引用到智能体…」选择桌面对话或新建对话。只带入选中的文本和来源，不复制整段会话、附件、审批和工具权限。主进程 `chat:reference:prepare` 核对终端归属，读取命令块并对文本做常见凭据脱敏，正文上限 8 KiB。

`conversationReference.ts` 按 topic 在内存中保留一条引用。引用仅进入草稿，保留用户问题，替换前确认。投递和发送时核对目标对话、智能体和终端会话，断线重连后需重新引用。确认发送才进入目标会话的普通消息流程，沿用目标的模式、知识库和工具审批。与排障草稿共享 `draftChannel.ts` 的挂载等待逻辑，两类草稿互斥。

**任务连续性**　发送后，用户问题与 `reference` 快照分别保存在消息中。命令块可携带主机标签、工作目录、执行时间和可信退出码。排障「引用结果」携带检查项、实际结果与验证状态。过期、未通过、检查通过和用户确认恢复分别标注。`referenceContent.ts` 在提交和重建历史时统一组装引用文本，定位 ID、路由和请求标识只留在本地。旧的纯文本消息保持原样。

「查看来源」通过 `terminalBlockNavigation.ts` 定位原消息或同一终端会话中的命令块。历史对话可在断开 SSH 时查看，定位不会重连主机。选区只有快照。来源删除、命令滚出历史或终端重连时，仍可阅读已发送的快照。

从桌面转入终端的请求在用户消息上记录 `referenceTurn`。仅同一请求成功结束的最后一条有效回复提供「返回原对话」。达到轮次上限后，继续时只关联续写的新结果。失败、停止、插入其他问题和分叉对话不会继承回传目标。重试和续写需核对原终端会话。回传只填入原对话草稿，保留已输入的问题，发送前仍由用户确认。

启动 Vite 开发服务后，运行 `DF_AGENT_HANDOFF=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs` 可用临时配置、回环 SSH 和模拟模型响应验证双向引用。要验证冷启动，先设置 `DF_BLOCK_SHOTS` 指向独立的空临时目录，首次运行保存模拟会话及截图，再加 `DF_RESTORE_REFERENCES=1` 运行同一脚本，核对历史定位和删除来源后的行为。

**智能终端与排障**　终端创建时主进程按窗口和 tabId 跟踪当前 sessionId。`terminalSessionState.cjs` 将解码后的数据交给 `terminalCommandHistory.cjs`，驱动命令状态、工具捕获和每个会话最近 20 条记录。状态推送不带命令文本或输出。SSH 使用 `sshShellStartup.cjs` 在单独的非交互通道检查默认 Shell 和版本，最多等待 10 秒。确认支持后为带 PTY 的登录 Shell 启用会话钩子，不向终端输入探测指令。Bash 在首次提示时加载。Zsh 使用临时私有目录中的符号链接从管道读取初始化脚本，随即删除链接和目录，恢复原来的 ZDOTDIR 并读取用户自己的启动文件。脚本不写用户配置。拒绝 exec 或识别失败时回到普通 SSH。请求集成的 PTY 建立时开始计时，首个可信提示符与 Pi 的首次执行共享 4 秒期限。探测超时或首个标记缺失时，仅在未操作的会话显示「重新连接」。确认后主进程复核归属和输入状态，`manual-reconnect` 事件触发原标签归档并重新拨号。期间出现人工输入、交互程序、密码请求、取消或断线时直接放弃本次命令。没有命令标记时仍可选择文本或排查当前屏幕。

**终端事件和交互**　`preload.cjs` 为每个终端事件通道共用一个 IPC 监听器，最后一个订阅者退出时释放。首屏输出可能早于创建结果返回，因此输出和退出按标签分发，命令状态、端口转发和文件事件按会话分发。接收端继续校验会话及重连批次。后台标签保留输出和命令边界，重新可见时再绘制命令标记。

**终端右侧栏**　`ChatApp` 根据当前分屏的终端标签选择工具入口，单个终端与聊天并排时，在聊天框中也可以操作同一终端的侧栏。保留标签右键拆分以及绑定对话的自动布局。`TerminalCommandBar` 按会话管理当前页、搜索词和目录，向顶部注册开关，底栏快捷操作直达同一个 `TerminalToolsSidebar`。宽度沿用 `sf.width`，默认 320px，宽窗停靠，窄窗浮在终端上方并留出底栏。收起侧栏不会停止转发或普通传输，退出 SFTP 文件页须先释放临时管理员授权。

本机文件列表使用 `terminal:local-files:list`，只读当前目录一级内容。首次打开优先使用本机 Shell 标记后紧接的 OSC 7 原始路径，缺失时回到用户主目录。手动浏览暂停跟随。双击文件调用 `file:open_path`，在 Finder 中显示使用 `terminal:local-files:reveal`。本机与 SFTP 共用虚拟列表和文件路径引用草稿，列表请求按窗口、标签和会话隔离。

`TerminalCommandBar` 保留生成命令、资源概览和传输列表等快捷浮层。终端、命令块与远程文件右键菜单通过 `useTerminalMenu` 处理定位、方向键、Esc 和点击外部关闭。历史列表保留常用操作，更多菜单只补充该行未提供的操作。SFTP 目录超过 100 项后只渲染可见区及相邻行，跨屏多选仍按完整列表计算，单批操作上限保持不变。

启动 Vite 后，运行 `DF_SMOKE_SFTP=1 DF_SFTP_OPENSSH=1 DF_STAGE5=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs`，用临时 SSH 主机验证 1,200 项目录、浮层互斥、通知、菜单、排障预览与后台输出。使用 `DF_SMOKE_VIM=1` 单独验证本机 Vim、窗口缩放和拖动分屏。

**命令块与双向定位**　`pty:output` 和 `ssh:output` 通过可选的 `boundaries` 携带提示符、开始和结束位置。偏移量按过滤后显示文本的 UTF-16 下标计算。开始和结束边界附带命令摘要，不含原始命令或输出。`terminalBlocks.ts` 在 xterm 写入回调中创建行标记，每个实例保留最多 200 个已完成命令的位置和一个运行中的位置。最近 20 条命令仍由主进程提供排障证据。

`terminalBlockNavigation.ts` 在当前窗口用话题、请求和工具调用 ID 关联实际终端会话与命令。聊天记录保存 `toolRequestId`，定位索引只存在于内存。跳转只激活已有标签，工具卡片先按虚拟列表索引滚动，再按消息 ID 校验并高亮。清屏、标记滚出缓冲区、断线和关闭都会移除映射。详见[命令块方案](v0.8.1-terminal-blocks.md)。

**命令历史和收藏**　终端按 ⌘⇧H 打开历史，空格分隔关键词，方向键选择，⌘C 复制，回车仅填入。默认搜索当前会话，更多菜单可开启本地历史。`terminalCommandStore.cjs` 通过 Electron `safeStorage` 异步加密后写入 `userData/terminal-commands.db`。只记录开启后的完整命令和基本状态，不保存输出。按连接目标去重，每个主机最多 500 条，总共 5000 条。收藏独立保存，最多 200 条，支持当前主机及全局范围。敏感信息过滤可能遗漏，避免在命令中携带密钥。清空历史保留收藏和用于排障的临时命令块。

Bash 的 DEBUG 钩子可能只返回首段。仅在单行输入摘要与该段精确匹配且 Shell 可信结束时允许复用，方向键编辑、复合命令等无法核实的记录仍只供定位和排障。运行 Vite 后可用 `DF_COMMAND_HISTORY=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs` 验证本机临时 SSH 场景。

**命令操作与排障验证**　`terminalCommandActions.cjs` 校验终端归属、命令完整性和输入状态，填入时只写一行文本，不追加回车。`ai/terminalSuggestion.cjs` 使用无工具的独立 Pi 请求生成建议。`ai/terminalDiagnosis.cjs` 按执行顺序汇总最多 5 条记录，在主进程保留经预览的证据。提交分析时不开放工具。

普通 Pi 命令和排障命令都通过 `recordTerminalFact` 保存命令结果。工具摘要与 `diagnosisProgress.ts` 共同检查开始标记、可信结束标记和退出码。只有标记为 `isDiagnosis` 且话题一致的 Pi 命令自动进入报告。参见[终端执行与回归](v0.8.6-terminal-execution.md)。`ai/terminalVerification.cjs` 只接受确认检查条件后、同一终端中产生的新记录。自动判定要求可信的结束标记，精确输出检查还要求输出完整。人工核对、Pi 的解释和用户确认恢复独立显示。详见[排障流程与验收用例](v0.8.2-terminal-workflow.md)。

**智能排障**　`terminalIncidents.cjs` 在可信手动命令结束时识别异常，复用命令摘要事件。`ai/diagnosisCase.cjs` 按终端会话保留当前根请求的已选证据、操作和多轮验证。`ai/isolatedGeneration.cjs` 用无工具的临时 Pi 会话生成建议。`ai/terminalPlan.cjs` 将单步授权绑定到具体流和一次工具调用，在审批前和 PTY 写入前核对命令。`ai/diagnosisReport.cjs` 在用户确认保存后通过现有 `mutateNote` 新建本地笔记。参见[实现与实机回归](v0.8.3-intelligent-diagnosis.md)。

**排障交互与执行边界**　`DiagnosisActions.tsx` 按话题、标签、会话和根请求订阅主进程快照。`diagnosisActions` 用执行事实确定操作顺序。计划控制器随任务保持挂载，收起面板保留草稿与运行状态。切换任务、模式或隐藏窗口会取消后续步骤。主进程按步骤状态和单独确认边界计算 `batchIds`，同时用于按钮计数和实际授权。未提交的尝试 15 秒后失效，暂停和停止核对尝试 ID。

「验证结果」只在本机准备已选材料。点击「生成验证方案」才调用无工具 Pi，点击「确认并验证」才创建检查并请求执行。未执行的检查可在重新核对后重试，已执行的检查必须重新发起。报告草稿仅保存在当前任务中，复核后手动保存。参见[交互规则和回归命令](v0.8.4-terminal-simplicity.md)。

**SSH 主机状态**　可见的 SSH 终端由 `HostResources` 发起采样，`ssh:resources` 校验窗口、标签和会话后，在原连接上用独立的非 PTY exec 通道读取 Linux 系统信息、`/proc` 和 `df -Pk /`。无需提权，不向交互终端输入命令。CPU 和非回环网卡合计速率取相邻两次采样之差，内存用量按 MemTotal − MemAvailable 计算。首次约 1 秒后补采，底栏每 10 秒刷新，展开概览后每 3 秒刷新。单次上限 5 秒、8 KiB，失败后按 15、30、60 秒退避，不支持的平台停止自动刷新。隐藏窗口、切走标签或断开连接时取消读取并释放计数器。

“让 Pi 分析”由主进程核对采样时间，用当前会话最近 30 秒内的最新快照创建排障草稿。后续刷新不会改变草稿，用户可修改问题并手动发送。首轮只分析快照，沿用已有排障流程的工具限制。运行 `DF_SMOKE_RESOURCES=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs` 可在本地 Vite 服务下用临时 SSH 端点和模拟模型验证。

**SSH 本地端口转发**　SSH 终端底栏的双向箭头或右侧栏的「转发」打开 `SshForwardPanel`。指定本地端口、远程地址和远程端口，目标地址由 SSH 主机访问。只监听本机 `127.0.0.1`，应用不修改远端配置。`sshForwardService.cjs` 校验窗口、标签和会话，复用同一条 SSH 连接，每个 TCP 客户端对应一个 `forwardOut` 通道。面板中的“监听中”仅表示本地端口已打开，目标不可达会在发起访问后显示。浏览器按钮使用本地 HTTP 地址。

默认规则在当前会话内有效，意外断线后同一标签重新连接相同主机可保留临时规则。勾选“保存到当前主机”后，规则写入 `userData/ssh-forwards.json`，按已保存主机 ID、账号、目标、跳板及主机密钥指纹隔离。关闭标签、断线或退出会释放监听及客户端连接，重连和重启都需手动启动。启动 Vite 后执行 `DF_SMOKE_FORWARD=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs` 验证本地转发、HTTP、错误恢复和资源回收。

**SSH 文件传输**　右侧栏的 `SftpPanel` 通过 `sftp:*` 调用主进程 `sftpTransferService.cjs`。主进程核对窗口、标签与会话，复用已认证连接开独立通道。拖拽文件由 preload 解析，系统选择框由主进程打开，上传确认只接受本会话的临时选择凭证。默认目录取带本会话标记的提示符紧接的 OSC 7，无法确认时使用 SFTP 默认目录。工作目录变化时只广播目录版本号，侧栏按需重新读取。浏览同一目录时不会被重复提示符重置，编辑、选择或确认上传时暂缓跟随。每批最多 100 个顶层项目，按会话串行、分块读写。文件夹先扫描再写入同级临时目录，整棵目录完成后重命名。每棵树最多 10 万项、128 层，含符号链接或特殊文件时整棵树停止传输，不跟随链接，不合并或覆盖已有文件夹。远程覆盖要求服务器支持 OpenSSH 原子重命名。断线后仅原标签、相同连接目标和主机密钥链可手动从头重试。引用远程文件复用绑定草稿的会话校验，用户确认发送前不触发 Pi。

**远程文件编辑**　每个 SSH 标签拥有一个 `RemoteFileEditor`，断线和切换视图保留内存草稿。双击普通文件或右键「打开编辑」可编辑 1 MiB 以内的 UTF-8 文本。⌘F 查找替换，⌘I 生成选区或全文的修改预览，⌘Z 撤销，⌘S 写回。Pi 使用无工具的隔离会话，最多接收 32 KiB 文本。应用修改只更新草稿，引用到聊天只填入待发送内容。

`sftpEditorService.cjs` 绑定窗口、标签、连接目标及主机密钥。保存时复核原始字节摘要、属主和权限，验证同目录临时文件后再次复核，通过 OpenSSH POSIX rename 原子替换。冲突保留草稿，重连后只核对，不自动重试写入。SFTP 没有对比后交换操作，外部进程仍可能在最终核对和替换之间写入。替换会改变 inode，无法保留硬链接关系、ACL 或扩展属性。断线可能留下 `.desktopfairy-*.part` 临时文件。

**受控 SFTP 提权**　远程文件侧栏的盾牌按钮触发主进程原生确认。仅在受信任的主机上使用。主机须允许非交互终端下的 sudo 和独立 OpenSSH `sftp-server`。主进程先用 `sudo -k -n` 尝试无密码启动，明确要求密码时才提供一次性密码框。密码通过独立 exec 通道响应随机提示符，不复用登录凭证，不写入设置、终端或 Pi。要求 TTY、缺少二进制或策略拒绝时不改变服务器配置。

`electron/sftpAccess.cjs` 将 ssh2 的 SFTP 协议适配到 exec 通道。授权只适用于当前窗口、标签和连接，上传、保存与删除均需确认。管理员模式暂停自动跟随终端目录。管理员文档禁用 Pi 修改和内容引用。退出提权、关闭文件侧栏、断线或空闲五分钟后释放授权；有活动传输时先完成或取消。重新连接不会恢复管理员通道、重放任务或自动重读管理员文件。若有草稿，请重新授权并打开同一文件核对。

启动 Vite 后执行 `DF_SMOKE_SFTP=1 DF_SFTP_OPENSSH=1 DF_SFTP_ACCESS=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs`。该用例使用本机临时 SSH 和 OpenSSH 的只读、读写通道模拟权限差异，不调用本机 sudo。升级 ssh2 后请重跑，覆盖 exec 适配器与真实 SFTP 协议的兼容性。

启动 Vite 后执行 `DF_SMOKE_SFTP=1 DF_SFTP_OPENSSH=1 DF_SFTP_EDITOR=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs` 验证编辑、选区生成、保存冲突和断线恢复，使用本机临时主机和模拟模型响应。

启动 Vite 后执行 `DF_SMOKE_SFTP=1 node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs` 验证文件传输。可加 `DF_SFTP_MENU=1` 验证右键菜单及删除保护，`DF_SFTP_TREE=1` 验证侧栏和目录传输，`DF_SFTP_LARGE=1` 测试 1 GiB 上传，或在 macOS 加 `DF_SFTP_OPENSSH=1` 测试原子覆盖。

**SSH 断线与重连**　`sshService.cjs` 按窗口和标签管理交互连接。`attemptId` 只定位一次拨号，终端输入和工具授权始终绑定 `sessionId`。主进程判断故障类型，`sshReconnect.ts` 在原标签内按 2、5、10 秒退避，连续稳定 30 秒后重置次数。重连时重新核对主机、跳板和凭据，重新建立 Shell。`TerminalPage` 用独立的只读文本保存上次普通屏幕，当前屏幕快照只来自新 xterm。

断线先结算命令事实，再由 `AiStreamManager.abortTerminal` 停止对应的 Pi 流。`AgentInputQueue` 只消费属于当前 SSH 会话的待发项。断线前的补充需要手动取回，未保存的排障报告可从原对话恢复为重新校验的预览。重连不会恢复远端进程、目录、输入行或审批。参见[断线保护与验收](v0.8.5-ssh-reconnect.md)。

**终端状态与接管**　`terminalControl.cjs` 统一处理 SSH 和本机 PTY。每次连接给 Shell 提示符附加随机会话标记，用于区分迟到或无关的输出，不作为权限凭据。`terminal_context(mode="status")` 可查询当前状态。普通执行、智能审批和继续排障都在写入前检查就绪状态，本机另查前台进程。未收到本次 Shell 的提示符、有未提交输入、正在执行、进入备用屏幕、等待密码或中断后尚未恢复时，禁止 Pi 向交互终端写入命令。手动操作和屏幕排障仍可用。

**SSH 子 Shell**　用户在已启用命令识别的登录 Shell 中执行 `sudo su`、`su -`、`sudo -i` 或 `sudo -s` 后，主进程等待密码交互结束和提示符稳定。它通过同一连接上的只读 SSH 通道，用 `ps` 和 `awk` 核对前台 Bash 或 Zsh 是否由该登录 Shell 经 su 或 sudo 启动。确认后自动向原终端发送一次临时初始化命令，不修改远程 Shell 配置。收到匹配的子 Shell 标记后，Pi 才能逐条申请执行命令。退出后原 Shell 的标记恢复生效。无法确认前台进程、用户已开始输入或初始化超时时保留手动控制，不自动重发初始化命令。

同批工具调用中包含 `Terminal` 时，Pi 按顺序执行，避免多条命令抢占同一交互终端。普通对话中，终端正在执行其他命令时拒绝本次写入，收到可信提示符后本轮仍可继续。

识别到常见密码或验证码提示时暂停命令计时，用户点击「前往终端输入」后在原终端输入，回车后继续计时。点击「接管」按窗口、标签、会话和命令 ID 校验后停止本轮 Pi 请求，保留前台进程。用户直接按 Ctrl+C 会把按键转交前台程序。工具取消或超时只对已发送的命令请求中断，不补写探测命令。中断后需重新收到对应提示符才能继续执行。

`terminal:diagnosis:prepare` 在主进程按命令 ID 或指定快照生成有限、脱敏的证据，敏感或截断内容需预览。点击后先将排障草稿放入绑定对话的输入框，保留原草稿。用户可补充问题或取消，只有主动发送时 `ai:stream_open` 才领取与窗口、话题和会话绑定的 30 分钟一次性引用。首轮沿用当前 Pi 历史，禁用工具及追加消息。发送过的证据会进入该话题的模型历史。单独的「继续排查」输入栏保留原草稿，执行能力限于当前终端及当前模式允许的操作。跨会话、失效引用和终端未就绪时拒绝执行。普通输入栏仍按原会话规则发送。

用户指定机器并要求连接或操作时，助手先调用 `ssh_hosts(action="list")` 获取实时列表，核对名称、地址、端口及账号；列表优先读取主进程设置快照。用户提供的“机器 id”视为线索，可指简称、别名、部分 IP、分组或用途；模型结合列表及对话上下文筛选候选，展示主机身份与推荐理由，通过 `AskUserQuestion` 确认后才使用列表中的真实 `hostId` 调用工具。推断得到的候选即使只有一台也需确认；不能直接透传模糊 id，或仅凭字面不匹配判断目标不存在。目标缺失、重名或名称与 id 不一致时，也需先澄清。运行时也会读取已保存列表校验目标：未匹配时提供现有主机供选择，无已保存主机时询问配置并阻止执行。已授权主机也不能凭模糊匹配跳过确认；未保存目标必须经用户批准保存后才能连接。

`ssh_exec(sudo: true)` 在逐条确认后以 root 执行整条 shell 命令，目标命令的 stdin 为 `/dev/null`。收到 sudo 认证提示后，优先使用已验证的 sudo 密码缓存。无缓存时，主进程自动尝试一次当前 SSH 目标账号的登录密码。没有登录密码或 sudo 再次提示认证时，通过 `AskUserQuestion` 密码卡让用户手动输入。登录密码不传入 renderer，卡片完成事件不回显密码。成功验证的密码按 topic、主机及账号在主进程内存缓存最多 10 分钟，认证失败清除缓存并重新询问。普通命令不自动响应密码提示，智能体不得自行索取密码或在工具参数中传递密码。

启动时在 `userData/terminal-assistant-migration-v1/` 备份原设置和 topic 索引后，丢弃 `terminal-assistant` / `host-assistant` 配置，并把这些 id 的会话 `agentId` 改绑到 `personal-assistant`；消息文件不重写。旧终端助手的模型、SOUL、技能和 MCP 不合并进小雅。

---

## 8. 设置项（AppSettings 摘要）

```ts
interface AppSettings {
  // AI
  activeProviderId: string;
  providers: LlmProvider[];
  chatBackend: string;          // "agent" | "providerId::modelName"

  // 多智能体
  agents: AgentConfig[];         // 内置小雅 personal-assistant + 自定义
  activeChatAgentId: string;     // 新对话和新连接的默认智能体

  // 划词
  selectionEnabled: boolean;
  selectionTriggerMode: 'shortcut' | 'auto';
  selectionShortcut: string;
  selectionAutoSend: boolean;
  selectionMaxLength: number;
  searchEngine: string;
  selectionActions: SelectionActionItem[];

  // Live2D
  modelPath: string;
  customModels: { name: string; path: string }[];
  windowWidth: number;
  windowHeight: number;
  modelScale: number;
  modelOffsetX: number;
  modelOffsetY: number;
  live2dReactive: boolean;
  live2dSpeechBubble: boolean;
  live2dSpeechBubbleMaxChars: number;

  // MCP（服务器全局管理，agent 通过 mcpServerIds 绑定）
  mcpServers: McpServer[];

  // 网络搜索
  webSearch: WebSearchConfig;

  // 其他
  deletedSystemProviderIds: string[];
}

interface AgentConfig {
  id: string;                    // normalize 缺省生成 uuid
  builtinRole?: 'personal-assistant';
  name: string;
  avatar: string;                // emoji 或 img:relativePath（agent-avatar/<safeId><ext>）
  description: string;
  providerId: string;
  modelName: string;
  soul: string;                 // SOUL.md — 人格与执行规则
  disabledToolIds: string[];    // 旧配置兼容；统一后优先使用 toolOverrides
  toolOverrides?: Record<string, boolean>; // 缺省跟随环境默认，true/false 为用户偏好
  mcpServerIds: string[];
  enabledSkillIds: string[];
  knowledgeBaseIds: string[];
  maxTurns: number;
  envVars: Record<string, string>;
  chatMode: ChatMode;           // agent 默认对话模式（会话可覆盖）
  reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high';
}
```

---

## 9. macOS 特殊行为

| 行为 | 实现 |
|------|------|
| 透明主窗 | `transparent: true, frame: false` |
| 全 Space 置顶 | `setAlwaysOnTop(true, 'screen-saver')` + `setVisibleOnAllWorkspaces` |
| 关闭 = 隐藏 | `close` → `preventDefault` + `hide()` |
| 隐藏 Dock 图标 | `app.dock.hide()`（Accessory 策略） |
| 跨 Space 拖动 | 自定义 `mousemove` + `setPosition`，非 `-webkit-app-region` |
| Cmd+W 关闭窗口 | 应用菜单「窗口」→ `role: 'close'`（触发 close 事件 → 隐藏） |
| 划词自动模式 | 需辅助功能权限 |

---

## 10. 开发阶段与待办

| 阶段 | 内容 | 状态 |
|------|------|------|
| 一 | Electron + React 透明窗、托盘、设置 | ✓ |
| 二 | Live2D SDK、跟随、动作表情 | ✓ |
| 三 | OpenAI 兼容流式对话、Markdown | ✓ |
| 四 | 多 Provider（OpenAI + Ollama）、管理模型、检测 | ✓ |
| 五 | 划词助手、聊天输入栏、附件 | ✓ |
| 六 | 智能体模式：系统提示词、工具调用、技能、MCP | ✓ |
| 七 | 多会话管理、快捷指令、AI 压缩上下文 | ✓ |
| 八 | 对话模式（计划 / 自动编辑 / 全自动） | ✓ |
| 九 | Pi 插件管理与共享记忆 | ✓ |
| 十 | 网络搜索（多 Provider） | ✓ |
| 十一 | TTS 播放与嘴型同步 | 待做 |
| 十二 | ASR | 待做 |

---

## 11. 风险与约定

| 项 | 说明 |
|----|------|
| IPC 安全 | 新通道必须同时加入 `preload.cjs` 白名单与 `main.cjs` / `*Service.cjs` handler |
| 配置双写 | UI 改 localStorage；需 `settings:sync` 才写盘并推送所有窗口 |
| 设置竞态 | `ChatPage` 和 `SettingsPage` 同时监听 `settings:updated`；`SettingsPage` 用 `JSON.stringify` 比较避免循环 |
| 主进程热重载 | dev 下 `electron/*.cjs` 改动触发 `app.relaunch()`（`ELECTRON_HOT_RELOAD=0` 可关） |
| Live2D 生命周期 | 仅 `Live2DCanvas` mount/unmount 时创建/释放 Controller |
| Live2D SDK | `src/live2d/framework/` 为只读，通过 `@framework` 别名导入 |
| Ollama Host | 建议 `http://localhost:11434`（无需 `/v1` 后缀） |
| 附件 vision | 图片 multimodal 依赖模型能力，不支持时会报错 |
| 技能保护 | `find-skills` 和 `skill-creator` 为内置受保护技能，不可删除 |

---

## 附录：聊天请求示例

```ts
import { openAgentStream } from './services/aiTransport/IpcChatTransport';

await openAgentStream({
  topicId: 'topic-uuid',           // Chat 会话 ID；终端用 terminal:<tabId>
  requestId: crypto.randomUUID(),
  messages: [{ role: 'user', content: '帮我读取文件' }],
  apiConfig: { apiHost, apiKey, providerType, modelName },
  agentConfig: settings.agent,
});
// 监听 chat:stream:chunk / agent:stream:tool / chat:stream:done（与旧版相同）
// 关窗重连：attachTopicStream(topicId) 回放 legacyEvents

// 快捷指令 /compact — 入口将操作编码为 compact: true，历史不包含摘要指令
handleSend(COMPACT_PROMPT);  // main 生成结构化摘要，checkpoint 事件提交摘要 + 近期原文
```

---

## Obsidian / Markdown vault 知识库

知识库直接挂载一个或多个本机目录，检索和编辑使用同一份原文件。允许没有 `.obsidian` 的普通 Markdown 目录；仅索引 `.md` / `.markdown`，默认跳过隐藏文件、隐藏目录、符号链接，并支持每个 vault 的相对子目录排除。重复路径去重，父子目录不能重复挂载。旧导入式知识库与文档处理入口已移除；历史磁盘文件不迁移、不主动清理。

- `electron/knowledge/vaultService.cjs`：vault 目录配置、IPC、递归文件监听、防抖、启动和每分钟补扫、worker 生命周期。配置位于 `userData/vault-knowledge/vaults.json`，索引位于同目录 `indexes/`。配置由专用 IPC 原子写盘，并通过 `knowledge:updated` 广播；不向 vault 写入 `.index` 等文件。
- `vaultWorker.cjs`：后台 SQLite FTS5 索引，按文件修改时间和大小增量更新；每 100 个文件让出执行权，支持索引期间查询。标题、aliases、tags、路径、正文按不同权重检索；中日韩文字按字符分词并以短语检索，英文按词和大小写归一。查询作为文本处理，不接受原始 FTS 运算符。
- `vaultFiles.cjs`：共享路径与排除校验、无符号链接读取、YAML frontmatter、按行分段。单篇文件上限 16 MB，超限在索引提示中显示；读取每次默认 200 行、最多 500 行 / 32 KB。

绑定字段沿用 `knowledgeBaseIds`，内容为 vault ID。agent 默认选择可被对话覆盖，显式空数组表示不使用知识库；无效 ID 在发送时过滤。选中有效 vault 后，Pi 会话可用 `kb_search`、`kb_read`、`kb_resolve_link`，非只读模式还可用 `kb_create`、`kb_edit`、`kb_delete`。聊天页和绑定终端的主机对话共用同一条 agent 流。主机对话中的知识库仍指本机已选 vault。取消沿用流与单工具的合并 AbortSignal。普通对话不使用知识库，不再进行对话前检索注入。

`kb_search` 返回 vault、路径、标题、当前源文件片段和原文行号，默认 10 条、最多 50 条；`kb_read` 始终读取当前磁盘原文并返回后续行号。`kb_resolve_link` 支持 Wiki / Markdown 内链和标题锚点，优先源目录相对路径、再 vault 根目录路径、最后笔记名或别名；多个候选交由 agent 选择。不会展开嵌入、建立知识图谱或运行插件查询。工具结果可用 vault / 相对路径 / 行号引用。

绑定后无需另设权限。新建、编辑和删除沿用当前对话的工具审批模式。

- `kb_create` 可创建缺失的父目录，文件已存在时拒绝覆盖。
- `kb_edit` 使用 `kb_read` 返回的 `version` 校验磁盘版本，精确替换唯一匹配的原文片段，通过同目录临时文件原子替换。
- `kb_delete` 也校验版本，将单篇笔记放入系统废纸篓。操作成功后，后台 worker 更新相应文件的搜索索引。

vault 离线时保留挂载，返回明确错误，不返回缓存正文；目录恢复后补扫。移除挂载只删除应用内索引；排除规则同时作用于所有知识库工具，已有 Shell 等通用工具仍按原权限配置运行。

验证：`npm test -- src/shared/vaultKnowledge.test.ts`；`node scripts/benchmark-vault.cjs 50000` 在临时目录构造约 4 KB/篇的中英文笔记，验证完整索引、查询 p95 和全量核对后的增量可见时间，完成后清理临时文件。Electron 原生模块重建后需用 `ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/Electron.app/Contents/MacOS/Electron scripts/benchmark-vault.cjs 50000` 运行同一验证。

打包后的完整烟测：`node_modules/.bin/electron scripts/smoke-vault-electron.cjs release/mac-arm64/DesktopFairy.app/Contents/Resources/app.asar`。使用隔离临时 userData，验证四种 agent 环境的工具注册与执行、取消、目录监听、真实 preload / IPC、搜索与原文预览、排除规则及移除挂载；不会访问现有用户配置。
