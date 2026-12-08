import {
  analyzeJobsMapReduce,
  exportJobAnalysisJsonSchema,
  filterCandidateJobs,
  getPlatformDisplayName,
  JOB_ANALYST_SYSTEM_PROMPT,
  NormalizedJobSchema,
  parseResumeFile,
  PlatformIdSchema,
  rankTopJobs,
  sanitizeResumeText,
  type LocalStore,
  type NormalizedJob,
} from '@job-copilot/core';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { DraftInstruction, LocalWsBridge } from './bridge/ws-bridge.js';

export interface ServerDeps {
  store: LocalStore;
  bridge: LocalWsBridge;
}

function asTextResult(data: unknown, isError = false) {
  return {
    isError,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

export function createJobCopilotMcpServer({ store, bridge }: ServerDeps): McpServer {
  const server = new McpServer({
    name: 'job-copilot-mcp',
    version: '0.1.0',
  });

  server.tool(
    'get_profile_status',
    '检查是否已配置脱敏简历与意向地区、Chrome Bridge 连接状态以及是否探针捕获到在线简历',
    {},
    async () => {
      const profile = await store.getProfile();
      const jobs = await store.listJobs();
      const analyses = await store.listAnalyses();
      const bridgeStatus = bridge.getStatus();

      const salaryConfigured = Boolean(
        profile && profile.expectedSalary && profile.expectedSalary !== '面议',
      );

      return asTextResult({
        configured: Boolean(profile),
        salaryConfigured,
        profileSummary: profile
          ? {
              targetCities: profile.targetCities,
              expectedSalary: profile.expectedSalary,
              growthPriorities: profile.growthPriorities,
              preferredPlatforms: profile.preferredPlatforms,
              resumeSource: profile.resumeSource,
              resumeLength: profile.sanitizedResume.length,
              redactionSummary: profile.redactionSummary,
              updatedAt: profile.updatedAt,
            }
          : null,
        collectedJobsCount: jobs.length,
        savedAnalysesCount: analyses.length,
        bridgeStatus,
        setupHint: profile
          ? '档案已就绪，可直接采集或分析排序 Top 30。'
          : '首次使用必须先通过交互卡片询问：意向城市、期望薪资范围（如 18k+）、看重的额外成长方向与简历来源。',
      });
    },
  );

  server.tool(
    'setup_profile',
    '首次使用配置意向地区、期望薪资、成长偏好，并解析与 PII 脱敏保存求职者简历',
    {
      targetCities: z.array(z.string().min(1)).min(1),
      expectedSalary: z.string().optional(),
      growthPriorities: z.array(z.string()).optional(),
      preferredPlatforms: z.array(PlatformIdSchema).optional(),
      strictEducationFilter: z.boolean().optional(),
      greetingTemplates: z
        .object({
          aiAgent: z.string().min(1),
          general: z.string().min(1),
        })
        .optional(),
      resumeFilePath: z.string().optional(),
      resumeRawText: z.string().optional(),
      useProbedResume: z.boolean().optional(),
      candidateName: z.string().optional(),
    },
    async (args) => {
      let rawText = '';
      let resumeSource: 'boss_probe' | 'local_file' | 'raw_text' = 'raw_text';

      if (args.useProbedResume) {
        const probed = bridge.getLastProbedResume();
        if (!probed) {
          return asTextResult(
            { error: '尚未从浏览器捕获到在线简历，请让用户在插件里点“读取在线简历”或直接上传本地简历文件。' },
            true,
          );
        }
        rawText = probed.rawText;
        resumeSource = 'boss_probe';
      } else if (args.resumeFilePath) {
        rawText = await parseResumeFile(args.resumeFilePath);
        resumeSource = 'local_file';
      } else if (args.resumeRawText) {
        rawText = args.resumeRawText;
        resumeSource = 'raw_text';
      } else {
        return asTextResult(
          { error: '必须提供 resumeFilePath、resumeRawText 或设置 useProbedResume=true 之一。' },
          true,
        );
      }

      const sanitized = sanitizeResumeText(rawText, {
        candidateName: args.candidateName,
      });

      if (sanitized.sanitizedText.length < 10) {
        return asTextResult({ error: '解析后的简历正文过短，请检查文件是否为空或加密。' }, true);
      }

      const saved = await store.saveProfile({
        targetCities: args.targetCities,
        expectedSalary: args.expectedSalary ?? '面议',
        growthPriorities: args.growthPriorities ?? ['管理经验', '商业思维', '客户资源'],
        preferredPlatforms: args.preferredPlatforms ?? ['boss', 'zhaopin'],
        strictEducationFilter: args.strictEducationFilter ?? false,
        greetingTemplates: args.greetingTemplates,
        sanitizedResume: sanitized.sanitizedText,
        redactionSummary: sanitized.redactions,
        resumeSource,
        updatedAt: new Date().toISOString(),
      });

      return asTextResult({
        saved: true,
        profilePath: store.profilePath,
        resumeSource: saved.resumeSource,
        targetCities: saved.targetCities,
        redactions: sanitized.redactions,
        totalRedacted: sanitized.totalRedacted,
      });
    },
  );

  server.tool(
    'ingest_jobs',
    '向本地多平台候选池批量导入标准化岗位（支持 boss、zhaopin 等平台按 dedupKey 去重）',
    {
      jobs: z.array(NormalizedJobSchema).min(1),
    },
    async ({ jobs }) => {
      const stats = await store.upsertJobs(jobs);
      return asTextResult(stats);
    },
  );

  server.tool(
    'list_collected_jobs',
    '查询本地已沉淀的多平台候选岗位列表与按平台分布统计',
    {
      platform: z.enum(['all', 'boss', 'zhaopin', 'liepin', 'lagou', '51job', 'other']).optional(),
      city: z.string().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    },
    async (args) => {
      const allJobs = await store.listJobs();
      const filtered = await store.listJobs({
        platform: args.platform ?? 'all',
        city: args.city,
        limit: args.limit ?? 60,
      });

      const byPlatform: Record<string, number> = {};
      for (const j of allJobs) {
        byPlatform[j.platform] = (byPlatform[j.platform] || 0) + 1;
      }

      return asTextResult({
        totalInPool: allJobs.length,
        byPlatform,
        returnedCount: filtered.length,
        jobs: filtered,
      });
    },
  );

  server.tool(
    'analyze_and_rank_jobs',
    '结合脱敏简历与意向城市，对候选岗位执行 Map-Reduce 评估与 Top 30 排榜；未配独立 Key 时自动返回 host_llm 委托包给当前 Agent 推理',
    {
      platform: z.enum(['all', 'boss', 'zhaopin', 'liepin', 'lagou', '51job', 'other']).optional(),
      topN: z.number().int().min(1).max(50).optional(),
      model: z.string().optional(),
    },
    async (args) => {
      const profile = await store.getProfile();
      if (!profile) {
        return asTextResult(
          { error: '尚未建立求职档案，请先调用 setup_profile 配置意向地区和脱敏简历。' },
          true,
        );
      }

      const rawCandidates = await store.listJobs({
        platform: args.platform ?? 'all',
      });
      if (rawCandidates.length === 0) {
        return asTextResult(
          { error: '本地候选岗位池为空，请先在 Boss直聘或智联招聘页面点击插件采集，或调用 ingest_jobs。' },
          true,
        );
      }

      const { kept: candidates, filteredOutCount } = filterCandidateJobs(rawCandidates, profile);
      if (candidates.length === 0) {
        return asTextResult(
          {
            error: `候选池共 ${rawCandidates.length} 条，但全部被非 IT 噪音或薪资底线（${profile.expectedSalary}）过滤，请用精准 IT 关键词重新采集。`,
          },
          true,
        );
      }

      const topN = args.topN ?? 30;
      const useDirect = process.env.JOB_COPILOT_USE_DIRECT_LLM === 'true';
      const apiKey = useDirect ? process.env.LLM_API_KEY || process.env.OPENAI_API_KEY : undefined;

      if (apiKey) {
        const result = await analyzeJobsMapReduce(
          profile,
          candidates,
          {
            apiKey,
            baseUrl: process.env.LLM_BASE_URL,
            model: args.model || process.env.LLM_MODEL,
          },
          topN,
        );
        await store.saveAnalyses(result.ranked);
        return asTextResult({
          mode: 'direct_llm',
          topN,
          filteredOutCount,
          analyzedCount: result.ranked.length,
          rejectedCount: result.rejected.length,
          errors: result.errors,
          ranked: result.ranked,
        });
      }

      // Host-LLM 零额外 Key 模式：把脱敏数据与 Schema 交给当前宿主 Agent 模型生成后，回传 save_host_analysis_and_rank
      return asTextResult({
        mode: 'host_llm',
        instruction:
          '已启用宿主 Agent 直算模式。请逐条依据 systemPrompt 与 jsonSchema 评估 candidateJobs，并调用 save_host_analysis_and_rank 落盘排榜。',
        topN,
        filteredOutCount,
        systemPrompt: JOB_ANALYST_SYSTEM_PROMPT,
        jsonSchema: exportJobAnalysisJsonSchema(),
        profile: {
          targetCities: profile.targetCities,
          expectedSalary: profile.expectedSalary,
          growthPriorities: profile.growthPriorities,
          strictEducationFilter: profile.strictEducationFilter ?? false,
          greetingTemplates: profile.greetingTemplates ?? null,
          sanitizedResume: profile.sanitizedResume,
        },
        candidateJobs: candidates.slice(0, 60).map((j: NormalizedJob) => ({
          job_id: j.dedupKey,
          platform: j.platform,
          platform_name: getPlatformDisplayName(j.platform),
          company_name: j.companyName,
          company_meta: j.companyMeta,
          job_title: j.jobTitle,
          city: j.city,
          district: j.district,
          salary_raw: j.salaryRaw,
          hr_active: j.hrActive,
          jd_text: j.jdText,
          source_url: j.sourceUrl,
        })),
      });
    },
  );

  server.tool(
    'save_host_analysis_and_rank',
    '校验宿主 Agent 生成的岗位评估数组，按匹配度确定性排序截断 Top 30 并持久化',
    {
      results: z.array(z.unknown()).min(1),
      topN: z.number().int().min(1).max(50).optional(),
    },
    async ({ results, topN }) => {
      const outcome = rankTopJobs(results, topN ?? 30);
      await store.saveAnalyses(outcome.ranked);

      return asTextResult({
        savedCount: outcome.ranked.length,
        rejectedCount: outcome.rejected.length,
        rejected: outcome.rejected,
        ranked: outcome.ranked,
      });
    },
  );

  server.tool(
    'prepare_apply_drafts',
    '人机协同：根据用户勾选的 jobIds 下发定制破冰话术草稿到 Chrome Bridge（只填草稿打开页面，不自动发送）',
    {
      jobIds: z.array(z.string().min(1)).min(1),
    },
    async ({ jobIds }) => {
      const analyses = await store.listAnalyses();
      const jobs = await store.listJobs();
      const analysisMap = new Map(analyses.map((a) => [a.job_id, a]));
      const jobMap = new Map(jobs.map((j) => [j.dedupKey, j]));

      const drafts: DraftInstruction[] = [];
      const missing: string[] = [];

      for (const id of jobIds) {
        const a = analysisMap.get(id);
        const j = jobMap.get(id);
        if (!a || !j) {
          missing.push(id);
          continue;
        }
        drafts.push({
          jobId: id,
          platform: j.platform,
          companyName: j.companyName,
          jobTitle: j.jobTitle,
          sourceUrl: j.sourceUrl,
          icebreaker: a.icebreaker,
        });
      }

      const dispatch = bridge.sendPrepareDrafts(drafts);
      return asTextResult({
        mode: dispatch.deliveredToClients > 0 ? 'chrome_bridge_dispatched' : 'manual_copy_fallback',
        deliveredToClients: dispatch.deliveredToClients,
        draftsCount: drafts.length,
        missingJobIds: missing,
        drafts,
        safetyNote: '已按安全规范仅预填/复制招呼语并打开页面，请由求职者本人核对后点击发送。',
      });
    },
  );

  server.tool(
    'fetch_resume_from_browser',
    '远程驱动已连接的 Chrome 扩展自动读取 BOSS直聘 / 智联招聘在线简历（若遇登录或安全验证会立刻熔断返回原因），可选自动脱敏保存档案',
    {
      platform: z.enum(['boss', 'zhaopin']).optional(),
      autoSaveCities: z.array(z.string().min(1)).optional(),
      expectedSalary: z.string().optional(),
      growthPriorities: z.array(z.string()).optional(),
      candidateName: z.string().optional(),
    },
    async (args) => {
      const platform = args.platform ?? 'boss';
      try {
        const rpcRes = await bridge.requestFromClient<{
          ok: boolean;
          platform?: string;
          rawText?: string;
          blockedReason?: string;
          debug?: Record<string, unknown>;
          error?: string;
        }>('RPC_FETCH_RESUME', { platform }, 25000);

        if (!rpcRes.ok || !rpcRes.rawText) {
          return asTextResult(
            {
              ok: false,
              platform,
              blockedReason: rpcRes.blockedReason || null,
              debug: rpcRes.debug || null,
              error: rpcRes.error || '未能从浏览器页面读取到在线简历正文（可能未登录、触发验证或未上传在线简历）。',
            },
            true,
          );
        }

        bridge.setLastProbedResume(rpcRes.rawText, rpcRes.platform || platform);

        if (args.autoSaveCities && args.autoSaveCities.length > 0) {
          const sanitized = sanitizeResumeText(rpcRes.rawText, {
            candidateName: args.candidateName,
          });
          const saved = await store.saveProfile({
            targetCities: args.autoSaveCities,
            expectedSalary: args.expectedSalary ?? '面议',
            growthPriorities: args.growthPriorities ?? ['管理经验', '商业思维', '客户资源'],
            preferredPlatforms: ['boss', 'zhaopin'],
            strictEducationFilter: false,
            sanitizedResume: sanitized.sanitizedText,
            redactionSummary: sanitized.redactions,
            resumeSource: 'boss_probe',
            updatedAt: new Date().toISOString(),
          });
          return asTextResult({
            ok: true,
            autoSaved: true,
            platform: rpcRes.platform || platform,
            targetCities: saved.targetCities,
            redactions: sanitized.redactions,
            totalRedacted: sanitized.totalRedacted,
            resumeLength: saved.sanitizedResume.length,
          });
        }

        return asTextResult({
          ok: true,
          autoSaved: false,
          platform: rpcRes.platform || platform,
          capturedLength: rpcRes.rawText.length,
          nextStep: '已捕获在线简历，请调用 setup_profile(useProbedResume: true, targetCities: [...]) 脱敏落盘。',
        });
      } catch (err) {
        return asTextResult(
          { ok: false, error: err instanceof Error ? err.message : String(err) },
          true,
        );
      }
    },
  );

  server.tool(
    'collect_jobs_from_browser',
    '远程驱动已连接的 Chrome 扩展自动从 BOSS直聘 / 智联招聘搜索页采集岗位并去重存入本地候选池（遇登录/验证立刻熔断）',
    {
      platform: z.enum(['boss', 'zhaopin']).optional(),
      city: z.string().optional(),
      keyword: z.string().optional(),
      openIfMissing: z.boolean().optional(),
    },
    async (args) => {
      const platform = args.platform ?? 'boss';
      try {
        const rpcRes = await bridge.requestFromClient<{
          ok: boolean;
          platform?: string;
          jobs?: unknown[];
          blockedReason?: string;
          debug?: Record<string, unknown>;
          error?: string;
        }>(
          'RPC_COLLECT_JOBS',
          {
            platform,
            city: args.city,
            keyword: args.keyword,
            openIfMissing: args.openIfMissing ?? true,
          },
          25000,
        );

        if (!rpcRes.ok) {
          return asTextResult(
            {
              ok: false,
              platform,
              blockedReason: rpcRes.blockedReason || null,
              debug: rpcRes.debug || null,
              error: rpcRes.error || '浏览器采集未能返回岗位数据。',
            },
            true,
          );
        }

        const rawJobs = Array.isArray(rpcRes.jobs) ? rpcRes.jobs : [];
        const validJobs: NormalizedJob[] = [];
        for (const item of rawJobs) {
          const parsed = NormalizedJobSchema.safeParse(item);
          if (parsed.success) validJobs.push(parsed.data);
        }

        const stats = await store.upsertJobs(validJobs);
        return asTextResult({
          ok: true,
          platform: rpcRes.platform || platform,
          collectedFromPage: validJobs.length,
          debug: validJobs.length === 0 ? rpcRes.debug || null : undefined,
          ...stats,
        });
      } catch (err) {
        return asTextResult(
          { ok: false, error: err instanceof Error ? err.message : String(err) },
          true,
        );
      }
    },
  );

  return server;
}
