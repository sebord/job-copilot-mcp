import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { PlatformIdSchema, type PlatformId } from './platform.js';

export function makeJobDedupKey(platform: PlatformId, externalJobId: string): string {
  return `${platform}:${externalJobId.trim()}`;
}

export const NormalizedJobSchema = z.object({
  platform: PlatformIdSchema,
  externalJobId: z.string().min(1),
  dedupKey: z.string().min(1),
  companyName: z.string().min(1),
  companyMeta: z.string().default(''),
  jobTitle: z.string().min(1),
  city: z.string().default(''),
  district: z.string().default(''),
  salaryRaw: z.string().default('薪资面议'),
  hrActive: z.string().default(''),
  jdText: z.string().min(1),
  sourceUrl: z.string().min(1),
  externalCompanyBrief: z.string().default(''),
  collectedAt: z.string().min(1),
});

export type NormalizedJob = z.infer<typeof NormalizedJobSchema>;

export const GrowthTagSchema = z.enum([
  '管理经验',
  '商业思维',
  '客户资源',
  '核心架构壁垒',
  '行业头部背书',
  '纯执行无明显外溢',
]);

export const JobAnalysisResultSchema = z.object({
  job_id: z.string().min(1),
  platform: PlatformIdSchema,
  company_name: z.string().min(1),
  job_title: z.string().min(1),
  match_score: z.number().int().min(0).max(100),
  recommend_level: z.enum(['强烈建议投', '备选可投', '谨慎避坑']),
  one_liner: z.string().min(20),
  facts: z.object({
    salary_and_benefits: z.string().min(1),
    core_requirements: z.array(z.string()).max(4),
    city_match: z.boolean(),
  }),
  inferences: z.object({
    company_background: z.string().min(1),
    predicted_daily_business: z.string().min(1),
    confidence: z.enum(['high', 'medium', 'low']),
  }),
  extra_growth: z.object({
    summary: z.string().min(1),
    tags: z.array(GrowthTagSchema).min(1),
    evidence_from_jd: z.string().min(1),
  }),
  my_advantage: z.string().min(8),
  red_flags: z.array(z.string()),
  verify_questions: z.array(z.string()).length(2),
  icebreaker: z.string().min(10),
});

export type JobAnalysisResult = z.infer<typeof JobAnalysisResultSchema>;

/**
 * 导出标准 JSON Schema，用于大模型 Structured Outputs 或交由宿主 Agent 严格照单输出。
 */
export function exportJobAnalysisJsonSchema(): Record<string, unknown> {
  return zodToJsonSchema(JobAnalysisResultSchema, {
    name: 'JobAnalysisResult',
    $refStrategy: 'none',
  }) as Record<string, unknown>;
}
