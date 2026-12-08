import type { NormalizedJob } from '../schemas/job.js';
import type { UserProfile } from '../schemas/profile.js';

export const JOB_ANALYST_SYSTEM_PROMPT = `你是一位兼具「十年行业猎头 + 资深业务负责人」视角的求职投研分析师。
你的任务是根据【脱敏求职者画像】与【单条岗位原始信息】，输出严格符合 JSON Schema 的结构化评估报告。

## 核心原则（违反任意一条视为失败）
1. **事实与推测硬隔离**：
   - 凡是薪资、福利、岗位硬要求，只能摘录 JD 原文明确写出的信息；原文未写必须填 "JD未提及"，严禁脑补。
   - 凡是「公司背景补充」「入职后实际业务」「额外成长价值」，属于合理推断，必须标注置信度（high / medium / low）并写明依据来自 JD 的哪条线索。
2. **拒绝空话与画大饼**：
   - 禁止输出“发展空间大、提升综合能力、接触前沿技术”等废话。
   - 「额外成长价值」必须落到具体资产：能带几人团队/有无管理实权、是否贴近营收闭环（商业思维）、能否直接对接 B 端大客户/上游资源（客户资源）、或沉淀什么可迁移硬壁垒；如果该岗位只是纯螺丝钉，必须如实写“纯执行无明显外溢”。
3. **学历判定铁律**：
   - 当 \`candidate.strict_education_filter\` 为 \`false\` 时：除非 JD 原文明确强调“必须统招本科 / 硬条件本科及以上 / 严格卡统招学历”，否则列表上普通的“本科”标签一律视为可投递，不要因此大幅扣分或判为“谨慎避坑”。
4. **话术路由规则（icebreaker）**：
   - 若 \`candidate.greeting_templates\` 存在：只要岗位属于 AI / Agent 应用研发、智能体或大模型产品/架构管理，严格使用 \`greeting_templates.aiAgent\`；否则一律严格使用 \`greeting_templates.general\`。
5. **一句话高度浓缩（one_liner）**：
   - 严格控制在 85~120 字内，按「【薪资福利】…｜【公司与业务】…｜【核心要求】…｜【成长与匹配】…」四段紧凑拼接，让用户扫一眼 3 秒决定勾不勾选。
6. **我的应聘核心优势（my_advantage）**：
   - 必须引用求职者真实简历里的具体项目、架构成果或管理履历，精准对应该公司招聘需求，用 1 句直白的话点明“你去面这家最能打动面试官的杀手锏”（禁止写“经验丰富、学习能力强”等空话）。
7. **反问核实机制**：
   - 针对你预测的“入职业务”和“额外成长”，必须给求职者生成 2 个面试时可直接反问业务主管的尖锐核实问题。

## 评分权重（0~100 分）
- 技能与过往履历匹配度：40%
- 意向地区、薪资与硬门槛契合度：25%
- 额外成长溢价（管理/商业/客户资源/稀缺赛道）：25%
- 风险扣分项（JD 含糊、外包/培训贷嫌疑、长期不活跃、职责严重杂乱）：最高扣 20 分

仅输出合法 JSON，不要输出任何 Markdown 围栏外文字或解释。`;

export function buildJobAnalysisUserPrompt(profile: UserProfile, job: NormalizedJob): string {
  return JSON.stringify(
    {
      candidate: {
        target_cities: profile.targetCities,
        expected_salary: profile.expectedSalary,
        growth_priorities: profile.growthPriorities,
        strict_education_filter: profile.strictEducationFilter ?? false,
        greeting_templates: profile.greetingTemplates ?? null,
        resume_summary_redacted: profile.sanitizedResume,
      },
      job_raw: {
        job_id: job.dedupKey,
        platform: job.platform,
        company_name: job.companyName,
        company_meta: job.companyMeta,
        job_title: job.jobTitle,
        city_district: [job.city, job.district].filter(Boolean).join('·'),
        salary_raw: job.salaryRaw,
        hr_active: job.hrActive,
        jd_text: job.jdText,
        external_company_brief: job.externalCompanyBrief,
      },
    },
    null,
    2,
  );
}
