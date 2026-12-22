# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

（Electron 桌面应用；渲染端为 Web 技术，仅支持 macOS Apple Silicon。）

## Users

开发者 / 技术型用户。自己配置 Provider、模型与 MCP，重度使用终端与智能体工具；桌面常驻使用。

## Product Purpose

DesktopFairy 是基于 Pi Coding Agent 构建的 macOS 智能体终端服务，面向需要在本机和 SSH 主机上开发、测试和运维的用户。用户可以在对话里描述任务，核对智能体准备执行的命令，并在绑定的终端里查看输出或接手操作。

## Positioning

工作区围绕智能体对话与交互终端展开。Pi Coding Agent 管理模型上下文和工具调用，DesktopFairy 负责终端连接、操作审批和分屏展示。内置浏览器和本地知识库用于查阅文档、记录操作过程，Live2D、划词和截图提供桌面交互入口。

## Operating Context

- macOS 桌面常驻：透明悬浮 Live2D 主窗跨 Space 置顶，聊天窗左侧导航连接智能体、主机、知识库，设置单独一层
- 划词助手：选中文本快捷键/自动弹出工具栏，动作可跳转聊天
- 区域截图（`screencapture -i`）作为视觉输入入口
- 多会话管理、`/compact` 上下文压缩、对话模式（普通/计划/自动编辑/全自动）
- SOUL.md / USER.md 人格系统；智能体可通过 UpdateProfile 自动学习用户偏好
- 详细架构见 docs/arch.md

## Capabilities and Constraints

已实现：透明主窗 + 拟人化反应、流式对话（OpenAI 兼容 / Anthropic / Ollama）、多会话、智能体工具循环、技能系统、MCP、网络搜索（6 Provider）、内置终端（xterm + PTY，SSH）、Obsidian / Markdown vault 本地全文检索与笔记管理（SQLite FTS5）、划词助手、区域截图、系统托盘。

未实现：TTS 播放与嘴型同步（仅有设置开关）、ASR。

约束：
- 仅支持 macOS Apple Silicon；不做 Windows / Linux / Intel Mac
- 界面默认中文
- 开源免费，保持开源，不商业化
- 产品名称 DesktopFairy 不变
- 配置双写约定：UI 改 localStorage，`settings:sync` 写盘并广播（见 docs/arch.md §11）
- IPC 安全：新通道必须同时加入 preload 白名单与主进程 handler

## Brand Commitments

- 名称：DesktopFairy（不变）
- 内置模型仅 Live2D SDK 官方示例 Hiyori（无版权问题）；其他模型用户自行加载并遵守授权

## Evidence on Hand

- docs/arch.md — 完整技术架构文档（v3.0）
- docs/desktopfairy.png — 产品截图
- README.md — 功能清单与安装说明（Homebrew 私有 tap + GitHub Releases）
- 无客户证言、使用数据等营销素材；未来工作不得虚构

## Product Principles

1. **有感情的助手**：情感陪伴与工具能力同等重要，任何一侧的削弱都偏离定位。
2. **优先可运行、可扩展**：不做 Agent 平台与大而全编排（docs/arch.md 设计原则）。
3. **常驻不打扰**：透明置顶、关闭即隐藏、划词按需出现——桌面存在感以不干扰为前提。
4. **用户的数据归用户**：本地配置与多会话持久化、Obsidian / Markdown vault 本地全文检索与笔记管理。
5. **中文优先**：界面与文档默认中文。

## Accessibility & Inclusion

尚无已确立的产品级无障碍要求（Electron 桌面应用，macOS 辅助功能权限仅用于划词自动模式）。
