# Job Copilot MCP 架构说明（本地多 Agent + 多招聘平台 SPI）

## 设计原则
1. **脑手分离**：`@job-copilot/core` 零浏览器依赖，承载简历解析、PII 脱敏、6 维度 JSON Prompt、Zod Schema 与确定性 Top-30 排序。
2. **多平台 SPI**：`apps/chrome-bridge` 内所有站点只实现统一 `SiteAdapter` 接口（目前已内置 `BossZhipinAdapter` 与 `ZhaopinAdapter`），通过 `platform:externalJobId` 去重共存。新增猎聘/拉勾/51job 仅需增加一个适配器文件并注册，核心包与 MCP Server 零改动。
3. **本地闭环安全**：WebSocket Bridge 仅监听 `127.0.0.1`，握手校验高熵随机 Token 与 `Origin`（禁止任意网页跨站连接）；默认人机协同草稿填充，不提供自动点击发送功能。
4. **双推理模式**：支持 `LLM_API_KEY` 服务端直连 Map-Reduce，也支持 `host_llm` 模式直接把 Prompt 与 Schema 交给 Cursor / Claude Code / Antigravity 当前对话模型执行。
