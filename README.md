# DesktopFairy

DesktopFairy 是一款常驻 macOS 桌面的 Live2D 助手。你可以在同一个工作区里和智能体对话、查阅网页、操作终端，也可以直接让它整理本地 Markdown 笔记。

[下载安装包](https://github.com/meimeitou/DesktopFairy/releases/latest) · [安装与配置](#安装) · [用对话管理笔记](#用对话管理笔记) · [更新日志](CHANGELOG.md) · [开发](#开发)

![智能体在项目笔记中搜索发布清单，读取原文并列出待办事项和验收标准](docs/desktopfairy.png)

## 主要功能

| 场景 | 可以做什么 |
| --- | --- |
| 桌面陪伴 | 使用内置的 Hiyori，或加载你有权使用的 Live2D 模型。支持鼠标跟随、表情和回复气泡。 |
| 智能体对话 | 为不同任务配置模型、提示词和工具。通过标签页切换对话，拖动标签页并排查看两个任务。 |
| 本地知识库 | 连接 Obsidian 仓库或普通 Markdown 目录。让智能体按关键词检索、引用原文、创建笔记、修改指定段落或删除文件。 |
| 终端与 SSH | 连接本机或已保存的 SSH 主机，在分屏里一边对话，一边查看命令和输出。 |
| 内置浏览器 | 让智能体打开网页、提取内容或填写表单。需要登录时可以暂停并接管页面。[浏览器使用说明](docs/browser-agent.md#使用) |
| 快捷操作与扩展 | 通过划词助手、区域截图和全局快捷键发起任务。用技能、MCP 服务器和 Pi 扩展增加工具。 |

## 安装

支持 Apple Silicon Mac。

- **DMG**：从 [GitHub Releases](https://github.com/meimeitou/DesktopFairy/releases/latest) 下载 `DesktopFairy-*-arm64.dmg`，打开后将应用拖入「应用程序」。
- **Homebrew**：在终端执行以下命令。

  ```bash
  brew tap meimeitou/tap
  brew install --cask desktopfairy
  ```

  已安装的用户可运行 `brew update && brew upgrade --cask desktopfairy` 升级。

发布包使用 ad-hoc 签名。若首次启动提示无法验证开发者，尝试打开应用后，到「系统设置 → 隐私与安全性」选择「仍要打开」。[Apple 安装说明](https://support.apple.com/en-us/102445)

## 开始使用

1. 打开「设置 → AI 模型」，配置服务商和模型。支持 OpenAI 兼容接口、OpenAI Responses、Anthropic 和 Ollama。
2. 从左侧选择智能体，输入消息或拖入文件。按 `⌘K` 可以搜索智能体、主机和笔记。
3. 在输入栏选择[执行模式](#执行模式)。如果想在写入之前逐项检查改动，选择「审批模式」。

## 用对话管理笔记

1. 在「设置 → 知识库」中选择笔记目录。DesktopFairy 在本机建立全文索引，笔记保留在原目录，无需配置向量模型。
2. 点击输入栏的 **＋ → 知识库**，勾选本次对话要使用的目录。也可以在智能体设置中关联常用知识库。
3. 直接说出要做的事。比如先问「查一下发布清单，还有哪些事没做？」，再说「知识库的编辑和删除都验证过了，帮我把发布清单里的这一项勾上。」

在审批模式下，先核对知识库名称、文件路径和替换前后的文字，再点「允许」或「拒绝」。

![编辑笔记的审批卡显示项目笔记中的发布清单，以及任务从未完成变为已完成的改动](docs/knowledge-edit.png)

**绑定后，智能体可以直接修改本地原文件。** 在其他编辑器里保存了新内容后，智能体需要重新读取笔记才能继续编辑或删除。删除操作会把文件移到 macOS 废纸篓。只想查资料时，可以切换到只读模式。

知识库工具仅处理所选目录中的 `.md` 和 `.markdown` 文件，跳过隐藏目录、隐藏文件、符号链接以及设置中排除的目录。通用文件工具和终端有各自的执行规则。[知识库实现说明](docs/arch.md#obsidian--markdown-vault-知识库)

## 执行模式

| 模式 | 工具行为 |
| --- | --- |
| 审批模式 | 允许常规读取，修改文件、执行命令和网页交互需确认。 |
| 智能模式 | 在「设置 → 默认模型」选择决策模型。本地 bash、SSH 和交互终端会将完整候选命令发给决策模型。整条命令被判定为低风险且只读时，直接以当前账号在目标环境执行。涉及提权、首次跨主机、存在风险或无法判断时需确认。模型也会评估本地文件创建和小范围编辑。 |
| 只读模式 | 仅开放只读工具和操作。 |
| 自动模式 | 自动执行常规工具调用，强制审批的操作仍需确认。 |

点击审批卡上的「本次始终允许」，当前任务中可批量审批的操作将自动执行，包括终端场景下的 sudo 命令。任务结束后恢复原有审批模式。

## 开发

开发环境使用 Node.js 24。技术栈为 Electron、React 19、TypeScript、Vite 和 Live2D Cubism SDK。[架构文档](docs/arch.md)

```bash
npm ci
make dev             # 启动开发环境，默认打开 DevTools
make lint            # ESLint
npm test             # Vitest
make build-adhoc     # 生成 release/ 下的 ad-hoc 签名 DMG
```

使用 `make dev DEVTOOLS=0` 关闭 DevTools，或运行 `npm run build:dir` 仅生成应用目录。
