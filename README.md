# DesktopFairy

基于 Pi Coding Agent 构建的 macOS SSH 智能体终端。

[下载安装包](https://github.com/meimeitou/DesktopFairy/releases/latest) · [连接终端](#连接终端) · [用对话管理笔记](#用对话管理笔记) · [更新日志](CHANGELOG.md) · [开发](#开发)

![左侧智能体调用 Terminal 运行示例测试并解释结果，右侧本机终端显示命令及六项测试的输出](docs/agent-terminal.png)

## 主要功能

用 **SSH 智能体终端** 同时连接多台主机。每个 SSH 标签页左侧是智能体对话，右侧是对应的终端。让智能体在当前会话中执行命令、分析日志、排查故障，你也可以随时接手。在审批模式下，命令经你确认后才会执行。

另支持本机终端、本地知识库、[内置浏览器](docs/browser-agent.md#使用)、MCP、Pi 扩展和 Live2D 桌宠。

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

## 连接终端

1. 在「设置 → AI 模型」中配置服务商和模型。支持 OpenAI 兼容接口、OpenAI Responses、Anthropic 和 Ollama。
2. 点击左侧「主机」旁的「连接主机」，选择「本机」或已保存的 SSH 主机。首次连接远程主机时，也可以在「设置 → 远程主机」中添加连接。
3. 在左侧对话顶部核对绑定的主机，在输入栏选择[执行模式](#执行模式)。选用审批模式时，确认命令后就能在右侧看到执行过程和输出。

例如，在右侧终端进入项目目录后，可以这样问左侧的智能体。

> 在当前终端运行项目的测试。如果有失败，先告诉我哪一项失败、相关日志在哪里，暂时不要修改文件。

绑定的终端会沿用当前 Shell 的工作目录和环境。即使在 SSH 对话中，知识库工具访问的仍是 Mac 上选中的笔记目录。

## 用对话管理笔记

1. 在「设置 → 知识库」中选择笔记目录。DesktopFairy 在本机建立全文索引，笔记保留在原目录，无需配置向量模型。
2. 点击输入栏的 **＋ → 知识库**，勾选本次对话要使用的目录。也可以在智能体设置中关联常用知识库。
3. 直接问「查一下发布清单，还有哪些事没做？」智能体会搜索所选知识库，读取原文并标明出处。

![智能体读取项目笔记中的发布清单并列出待办事项和验收标准](docs/desktopfairy.png)

完成验证后，可以在同一段对话里说「知识库的编辑和删除都验证过了，帮我把发布清单里的这一项勾上。」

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

开发环境使用 Node.js 24。智能体运行时使用 `@earendil-works/pi-coding-agent`，界面使用 Electron、React 19、TypeScript、Vite 和 Live2D Cubism SDK。[架构文档](docs/arch.md)

```bash
npm ci
make dev             # 启动开发环境，默认打开 DevTools
make lint            # ESLint
npm test             # Vitest
make build-adhoc     # 生成 release/ 下的 ad-hoc 签名 DMG
```

使用 `make dev DEVTOOLS=0` 关闭 DevTools，或运行 `npm run build:dir` 仅生成应用目录。
