# 多平台（Windows / macOS）与多 Agent / IDE 接入指南

## 1. Windows 与 macOS 支持情况

| 平台 | 支持程度 | 关键差异与操作 |
|---|---|---|
| **macOS** | ✅ 原生开箱即用 | Chrome 加载 `apps/chrome-bridge/dist`；终端执行 `pbcopy < ~/.job-copilot/bridge-token` |
| **Windows 10/11** | ✅ 原生支持 | 安装 Node.js 18+ 后运行 `npm install && npm run build && npm run setup`；Edge 或 Chrome 打开 `edge://extensions` / `chrome://extensions` 加载 `apps\chrome-bridge\dist`；PowerShell 复制配对码：<br>`Get-Content "$env:USERPROFILE\.job-copilot\bridge-token" \| Set-Clipboard` |

> `npm run setup`（即 `scripts/setup-mcp.mjs`）会自动读取本机当前 `node` 绝对路径与仓库绝对路径，并在 `adapters/agent-skill/configs/generated-local-mcp.json` 生成可直接复制使用的配置（防止 Windows/macOS GUI 进程 `PATH` 缺失导致 `spawn node ENOENT`）。

---

## 2. 各大 Agent 与 IDE 产品接入矩阵

### A. 原生支持本地 Stdio MCP 的桌面端（零改造直连）
包括：**Antigravity**、**Cursor**、**Claude Code**、**Windsurf**、**Trae**：
1. 在项目根目录执行 `npm run setup` 生成 `adapters/agent-skill/configs/generated-local-mcp.json`；
2. 将配置复制到对应产品的 `mcp_config.json` / `mcp.json`；
3. 如宿主支持 Skill，挂载 `adapters/agent-skill/SKILL.md`。

### B. 本地桌面 IDE 通过 MCP 扩展接入（DevEco Studio / CodeArts IDE 本地版 / VS Code / IntelliJ）
**DevEco Studio** 与 **CodeArts IDE** 桌面本地版目前底层分别基于 IntelliJ/VS Code 架构，自身内置助手通常不直接开放用户自定义第三方 Stdio MCP 挂载，可通过以下方式零成本打通：
- **VS Code / CodeArts IDE（基于 Code-OSS/VS Code 架构）**：安装 **Cline**、**Roo Code** 或 **Continue** 插件 → 在插件的 MCP Servers 设置里导入 `adapters/agent-skill/configs/cline-vscode-deveco-codearts-mcp.json`（或先跑 `npm run setup` 复制 `generated-local-mcp.json`）。
- **DevEco Studio（JetBrains 架构）**：安装支持 MCP 的通用 AI 插件（或直接在同机 Cursor/Antigravity/Claude Code 里调用本工具，共用同一个本机 Chrome Bridge 与 `~/.job-copilot` 数据）。

### C. 云端容器 IDE（华为云 CloudIDE / CodeArts 云端 / Coder 远端工作区）
> **物理网络边界提醒**：云端 IDE 运行在远程 Linux 容器里，容器内的 `127.0.0.1:17890` **不是**你面前电脑 Chrome 所在的 `127.0.0.1:17890`，因此云端容器无法直接收到本机浏览器扩展推来的 WebSocket 数据。

提供两种官方打通方式：
1. **端口转发隧道方案（推荐，Coder / SSH Remote 最顺）**：
   - 使用 Coder CLI 或 SSH 端口转发，把云端容器里的 `17890` 端口与你本地机器建立隧道（`ssh -R 17890:127.0.0.1:17890 <remote-host>` 或 `coder port-forward`），让本机 Chrome 扩展通过本地回环连进远端 MCP Server 的 Bridge。
2. **无隧道降级方案（适合受限网络环境的 CloudIDE / CodeArts 云端）**：
   - 本机浏览器打开 Boss/智联采集后，直接从 `~/.job-copilot/jobs.json` 导出或复制岗位 JSON，调用 MCP 工具 `ingest_jobs` 导入云端 Agent 直接执行脱敏匹配与 Top 30 排榜。
