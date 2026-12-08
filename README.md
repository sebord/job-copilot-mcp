# Job Copilot MCP（跨 Windows / macOS · 本地多 Agent + 多平台 Chrome Bridge）

> 面向 **Antigravity / Cursor / Claude Code / Cline（VS Code·CodeArts·DevEco）** 的开源求职投研 MCP 插件（MIT 协议）。采用「本地大脑（MCP + Core）+ 本地浏览器只读手脚（Chrome/Edge Bridge）」闭环设计，支持 **BOSS直聘 + 智联招聘**，可低成本扩展猎聘/拉勾等站点。

## 核心特性
- **初次必问硬约束**：启动即引导确认「意向地区 + **期望薪资追求范围（如 18k+）** + 额外成长偏好 + 简历来源」。
- **隐私脱敏**：本地解析 `.pdf`/`.docx`/`.txt`/`.md` 或在线简历，送入大模型前自动抹去手机号、邮箱、身份证、微信号与姓名。
- **零额外模型成本**：默认走 `host_llm` 模式复用宿主 Agent 对话模型；也支持配置 `JOB_COPILOT_USE_DIRECT_LLM=true` + `LLM_API_KEY` 并发直算。
- **防风控人机协同**：Chrome Bridge 仅监听 `127.0.0.1` 并校验 `bridge-token` 与扩展 `Origin`，20 秒心跳保活不休眠；支持单卡逐家审阅，**绝不自动盲投**。

## 跨平台快速上手（Windows / macOS 通用 3 步）

### 1. 安装依赖、构建并自动生成本机配置
```bash
npm install
npm run build
npm run setup
```
执行 `npm run setup` 会自动探测本机 `node` 绝对路径与仓库路径，生成 `adapters/agent-skill/configs/generated-local-mcp.json`，并自动初始化本机 `bridge-token`。

### 2. 在你的 Agent / IDE 中挂载 MCP Server
- **Antigravity / Cursor / Claude Code / Windsurf / Trae**：直接把生成的 `generated-local-mcp.json` 内容复制到宿主 MCP 配置，并挂载 `adapters/agent-skill/SKILL.md`。
- **DevEco Studio / CodeArts IDE / CloudIDE / Coder**：完整接法（含 Cline/Roo Code 配置模板 `cline-vscode-deveco-codearts-mcp.json` 与云端端口转发方案）请见 [docs/multi-agent-setup.md](./docs/multi-agent-setup.md)。

### 3. 在 Chrome / Edge 加载扩展并配对
1. 打开 `chrome://extensions/`（或 Edge 打开 `edge://extensions/`）→ 开启「开发者模式」→ 点击「加载已解压的扩展程序 / 加载未打包的扩展程序」→ 选择 `apps/chrome-bridge/dist`。
2. 复制本机配对码：
   - **macOS**：`pbcopy < ~/.job-copilot/bridge-token`
   - **Windows PowerShell**：`Get-Content "$env:USERPROFILE\.job-copilot\bridge-token" | Set-Clipboard`
3. 点浏览器右上角插件图标，粘贴进 `bridge-token` 并点「保存并重连」，变绿「已连接」即可在对话里直接让 Agent 自动拉简历与采岗位。

## 5 分钟新增一个招聘平台（如猎聘）
1. 在 `packages/core/src/schemas/platform.ts` 的 `PlatformIdSchema` 确认平台枚举（已预留 `liepin`、`lagou`、`51job`）。
2. 在 `apps/chrome-bridge/src/adapters/` 新建 `liepin.ts` 实现 `SiteAdapter` 接口（`matchesUrl`、`getResumePageUrl`、`buildSearchUrl`、`detectAuthOrRiskBlock`、`collectJobsFromDocument`、`prepareGreetingDraft`）。
3. 在 `apps/chrome-bridge/src/adapters/registry.ts` 注册实例，并在 `apps/chrome-bridge/public/manifest.json` 追加域名权限后执行 `npm run build` 即可——**`@job-copilot/core` 与 `apps/mcp-server` 无需任何改动**。

## 开源协议与合规免责声明
- 本项目基于 [MIT License](./LICENSE) 开源，仅用于个人求职信息整理、学习研究与沟通效率辅助。
- 采用严格的**人机协同（Human-in-the-Loop）**原则：所有账号登录、页面浏览与最终发送确认均由本人在本地浏览器中完成，**不包含**自动批量投递、自动点击发送、反爬/CAPTCHA 绕过或任何模拟人类批量操作功能。
- 使用者须自行遵守目标招聘平台的服务条款（ToS）及所在国家/地区的相关法律法规，项目作者不对违规使用导致的账号风控或第三方纠纷承担责任。
