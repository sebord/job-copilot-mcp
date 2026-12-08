import {
  buildJobAnalysisUserPrompt,
  JOB_ANALYST_SYSTEM_PROMPT,
} from '../prompts/job-analyst.js';
import {
  JobAnalysisResultSchema,
  type JobAnalysisResult,
  type NormalizedJob,
} from '../schemas/job.js';
import type { UserProfile } from '../schemas/profile.js';

export interface RankRejection {
  index: number;
  job_id?: string;
  reason: string;
}

export interface RankTopJobsResult {
  ranked: JobAnalysisResult[];
  rejected: RankRejection[];
  totalInput: number;
}

/**
 * 确定性校验并排榜 Top N：不相信模型口头排序，代码级按 match_score + 城市匹配 + job_id 稳定排序。
 */
export function rankTopJobs(
  analyses: unknown[],
  topN = 30,
): RankTopJobsResult {
  const valid: JobAnalysisResult[] = [];
  const rejected: RankRejection[] = [];

  analyses.forEach((item, index) => {
    const parsed = JobAnalysisResultSchema.safeParse(item);
    if (parsed.success) {
      valid.push(parsed.data);
    } else {
      const maybeObj = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
      rejected.push({
        index,
        job_id: typeof maybeObj.job_id === 'string' ? maybeObj.job_id : undefined,
        reason: parsed.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
          .join('; '),
      });
    }
  });

  // 按 dedup job_id 去重，保留分数更高者
  const deduped = new Map<string, JobAnalysisResult>();
  for (const row of valid) {
    const prev = deduped.get(row.job_id);
    if (!prev || row.match_score > prev.match_score) {
      deduped.set(row.job_id, row);
    }
  }

  const sorted = Array.from(deduped.values()).sort((a, b) => {
    if (b.match_score !== a.match_score) return b.match_score - a.match_score;
    if (a.facts.city_match !== b.facts.city_match) {
      return a.facts.city_match ? -1 : 1;
    }
    return a.job_id.localeCompare(b.job_id);
  });

  return {
    ranked: sorted.slice(0, Math.max(1, topN)),
    rejected,
    totalInput: analyses.length,
  };
}

export interface LlmClientConfig {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  concurrency?: number;
}

function stripJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

async function analyzeSingleJob(
  profile: UserProfile,
  job: NormalizedJob,
  config: LlmClientConfig,
): Promise<unknown> {
  const baseUrl = (config.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = config.model || 'deepseek-chat';
  const userContent = buildJobAnalysisUserPrompt(profile, job);

  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const promptSuffix =
      attempt === 0
        ? ''
        : '\n\n上一次输出未能通过 JSON Schema 校验，请严格只返回完整合法的 JSON 对象。';
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: JOB_ANALYST_SYSTEM_PROMPT },
          { role: 'user', content: userContent + promptSuffix },
        ],
      }),
    });

    if (!res.ok) {
      lastError = new Error(`LLM HTTP ${res.status}: ${await res.text()}`);
      continue;
    }

    const payload = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = payload.choices?.[0]?.message?.content;
    if (!content) {
      lastError = new Error('LLM 返回空内容');
      continue;
    }
    try {
      const parsed = JSON.parse(stripJsonFence(content)) as Record<string, unknown>;
      parsed.job_id = job.dedupKey;
      parsed.platform = job.platform;
      return parsed;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastError ?? new Error(`分析岗位 ${job.dedupKey} 失败`);
}

/**
 * Map-Reduce 并发分析引擎：单家独立并发调用 + 代码级确定性排序截断 Top N。
 */
export async function analyzeJobsMapReduce(
  profile: UserProfile,
  jobs: NormalizedJob[],
  config: LlmClientConfig,
  topN = 30,
): Promise<{
  ranked: JobAnalysisResult[];
  rejected: RankRejection[];
  errors: Array<{ job_id: string; error: string }>;
}> {
  const concurrency = Math.max(1, Math.min(config.concurrency ?? 3, 8));
  const rawOutputs: unknown[] = [];
  const errors: Array<{ job_id: string; error: string }> = [];

  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < jobs.length) {
      const idx = cursor;
      cursor += 1;
      const job = jobs[idx];
      try {
        const result = await analyzeSingleJob(profile, job, config);
        rawOutputs.push(result);
      } catch (err) {
        errors.push({
          job_id: job.dedupKey,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length || 1) }, () => worker()));
  const rankedResult = rankTopJobs(rawOutputs, topN);
  return {
    ranked: rankedResult.ranked,
    rejected: rankedResult.rejected,
    errors,
  };
}
