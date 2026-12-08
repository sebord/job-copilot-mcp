---
name: job-copilot
description: 本地多平台求职投研助手（支持 BOSS直聘、智联招聘等），自动脱敏简历、按意向地区筛选排序 Top 30 家公司并生成一句话浓缩报告（薪资/福利/背景/核心需求/业务预测/额外成长），最后通过人机协同准备破冰话术。
---

# Job Copilot Skill（本地 MCP + Chrome Bridge 编排协议）

## 交互规范（原生卡片优先）
- 凡是需要用户做选择、确认或补充偏好的节点（如 Step 1 选意向城市、期望额外成长方向、简历提供方式；Step 4 勾选拟投递的岗位或确认是否全部准备草稿），**必须优先调用宿主 Agent 原生的交互式确认卡片工具（如 Antigravity 的 `ask_question`）** 弹出选择卡（自带「其他」输入框，可直接点选或手填），不要退回纯文字长段提问。
- 仅在宿主环境不具备原生选择卡工具时，才降级为简洁文字提问。

## Step 1：首次使用建档与脱敏
1. 先调用 MCP 工具 `get_profile_status`。
2. 若 `configured === false` 或 `salaryConfigured === false`：
   - 优先调用宿主原生选择卡（`ask_question`）一次性齐发 **4 道必选题**：
     1. **意向投递城市**（多选 + 自定义）；
     2. **期望薪资追求范围 / 最低底线**（如 `15k+`、`18k+`、`20k-30k`、`30k+` + 自定义，用于前置过滤低于底线的岗位与打分权重）；
     3. **看重的额外成长方向**（管理经验 / 商业思维 / 客户资源 / 核心架构壁垒）；
     4. **简历提供方式**（Boss/智联在线读取 / 本地 PDF/Word 路径 / 粘贴文本）。
   - 若用户选择从 BOSS直聘/智联在线简历读取且 `bridgeStatus.connectedClients > 0`，**直接调用 `fetch_resume_from_browser`（传入 `autoSaveCities`、`expectedSalary` 与 `growthPriorities` 自动脱敏建档）**，无需让用户手动切回浏览器点扩展按钮；仅当返回 `LOGIN_OR_VERIFY_REQUIRED` 或未能读取简历时，再提示用户去浏览器完成登录/验证或改传本地 PDF/Word 路径调用 `setup_profile`。

## Step 2：多平台候选岗位收集
1. 调用 `list_collected_jobs` 查看当前本地候选池数量与平台分布（支持 `boss`、`zhaopin` 等）。
2. 搜索关键词必须使用**精准 IT 岗位词**（如 `AI Agent`、`Java架构师`、`软件技术经理`、`Java技术负责人`、`全栈开发`），严禁搜泛词“技术负责人”以免混入建筑/制造噪音。
3. 若候选岗位不足 30 家且 `bridgeStatus.connectedClients > 0`，**直接调用 `collect_jobs_from_browser`（传入 `platform` 与意向 `city`）远程拉取并落盘**；若遇到平台登录或安全验证熔断，则提示用户手动处理一次再重试。

## Step 3：评估与 Top 30 一句话概括排榜
1. 调用 `analyze_and_rank_jobs`（`topN: 30`）。
2. 若返回 `mode: "host_llm"`，严格依照返回的 `systemPrompt`、`jsonSchema` 与脱敏 `profile` 对 `candidateJobs` 逐条评估：
   - **学历规则**：除非 JD 原文明确写死“必须统招本科 / 硬条件本科及以上”，否则普通“本科”标签一律视为可投递；
   - **话术路由**：若用户档案配了 `greetingTemplates`，AI/Agent 岗位用 `aiAgent` 模板，其余统一用 `general` 模板。
   再调用 `save_host_analysis_and_rank` 完成校验与确定性排序落盘。

## Step 4：单卡逐家确认与汇总（先记录，再决定是否投）
1. 排榜完成后，**优先使用 `ask_question` 每次只弹出 1 家公司确认卡**，并且**必须严格使用双换行 `\n\n` 强分段 + Emoji 锚点 + 每行不超过 35 字（话术只标类型标签，严禁贴 50 字全文导致挤成一坨）**：
   ```text
   【第 X/N 家 · 分数 · 级别】公司名 · 岗位名

   💰 薪资福利：...

   🏢 公司业务：...

   🎯 核心需求：...

   ⭐ 我的优势：基于简历具体项目与对方需求的核心卖点

   🚀 额外成长：...

   💬 拟用话术：AI/Agent 专属话术（或 通用研发管理话术）
   ```
   选项为：`✓ 确认投递（记录并看下一家）` / `✕ 不投 / 跳过（看下一家）` / `结束审阅，汇总已确认清单`。
2. 全程先记录确认结果，等 30 家审完或用户结束审阅后，汇总全部已确认公司与对应话术清单；待用户最终确认“开始准备/投哪几家”后，再调用 `prepare_apply_drafts` 推给 Chrome Bridge 打开页面预填草稿（**提示用户核对后亲手点击发送**，绝不自动盲投）。
