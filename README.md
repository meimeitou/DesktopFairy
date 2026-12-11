# DesktopFairy

常驻 macOS 桌面的 Live2D 伙伴，集成 AI 对话、浏览器、终端和本地知识库。

![DesktopFairy 截图](docs/desktopfairy.png)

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

1. 打开「设置 → AI 模型」，配置服务商和可用模型。支持 OpenAI 兼容接口、OpenAI Responses、Anthropic 和 Ollama。
2. 在「对话」中为智能体选择模型并发送消息。对话支持流式回复、图片和文本附件，输入 `/` 可查看包括 `/clear` 和 `/compact` 在内的快捷指令。
3. 在输入栏选择执行模式。

   | 模式 | 工具行为 |
   | --- | --- |
   | 审批模式 | 允许常规读取，修改文件、执行命令和网页交互需确认。 |
   | 智能模式 | 在「设置 → 默认模型」选择决策模型后，允许常规读取，并按风险判断本地文件的创建和小范围编辑是否需要审批。本地 bash 和 SSH 的候选命令会将完整命令文本发给决策模型。低风险且适合在隔离环境完成的命令会在目标机的一次性只读 Podman 容器中运行，使用容器的文件系统、工作目录和进程视图。需要宿主权限、模型不确定或容器执行失败时弹出审批。sudo 和首次跨主机仍须确认。 |
   | 只读模式 | 仅开放只读工具和操作。 |
   | 自动模式 | 自动执行常规工具调用，强制审批的操作仍需确认。 |

   审批卡上的「本次任务内允许」仅对当前任务启用自动模式，任务结束后恢复会话原有模式。

## 主要功能

- **Live2D 桌宠**支持悬浮置顶、鼠标跟随、表情和回复气泡。内置 Hiyori，可从「设置 → Live2D 配置」加载有授权的本地模型。
- **智能体**使用 Pi Coding Agent 运行，支持个人助手和终端助手。在「设置 → 工具」中管理技能和 MCP 服务器，在「设置 → Pi 扩展」中从 npm、HTTPS Git 仓库或本地路径添加扩展。启用后可在本地聊天中使用，扩展工具调用仍走审批。
- **内置浏览器**支持智能体读取网页、点击和填写表单。用户可暂停任务并接管页面。[浏览器使用说明](docs/browser-agent.md#使用)
- **终端**支持本地多标签、SSH 快速连接和已保存主机。终端助手可使用当前会话执行命令。
- **知识库**可挂载 Obsidian vault 或 Markdown 目录，提供本地全文搜索，并允许智能体按需读取原文。[知识库设计](docs/knowledge/README.md)
- **系统集成**提供菜单栏、全局快捷键、划词助手和区域截图。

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
