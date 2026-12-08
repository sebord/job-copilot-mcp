import type { NormalizedJob } from '../schemas/job.js';
import type { UserProfile } from '../schemas/profile.js';

const NON_IT_NOISE_PATTERNS = [
  '土木工程',
  '房屋建筑',
  '水利工程',
  '水利项目',
  '桥梁',
  '桥涵',
  '水电技术',
  '建造师',
  '餐饮',
  '厨师',
  '炒菜',
  '农/林/牧/渔',
  '装卸搬运',
  '风电',
  '旅游/景区',
  '园林景观',
  '机器视觉',
  '自动化设备',
  '电子与智能化工程',
  '弱电',
  '实习生',
  '评测标注',
  '技术服务岗',
];

const STRONG_SOFTWARE_WORDS = [
  'java',
  'agent',
  'ai',
  '后端',
  '全栈',
  '软件',
  '架构师',
  'golang',
  'python',
  'spring',
  '大模型',
  'llm',
  '智能体',
];

export function parseMinSalaryK(expectedSalary?: string): number {
  if (!expectedSalary) return 0;
  const m = expectedSalary.match(/(\d+(?:\.\d+)?)\s*[kK]/);
  if (m?.[1]) return Number(m[1]);
  const plain = expectedSalary.match(/^(\d+)/);
  return plain?.[1] ? Number(plain[1]) : 0;
}

export function parseMaxSalaryK(salaryRaw?: string): number | null {
  if (!salaryRaw) return null;
  if (salaryRaw.includes('元/天') || salaryRaw.includes('/天')) {
    const m = salaryRaw.match(/(\d+)(?:-(\d+))?/);
    const daily = Number(m?.[2] || m?.[1] || 0);
    return daily > 0 ? Math.round((daily * 22) / 1000) : null;
  }
  const range = salaryRaw.match(/(\d+(?:\.\d+)?)\s*[-~到]\s*(\d+(?:\.\d+)?)\s*[kK]/);
  if (range?.[2]) return Number(range[2]);
  const single = salaryRaw.match(/(\d+(?:\.\d+)?)\s*[kK]/);
  if (single?.[1]) return Number(single[1]);
  return null;
}

export function isNonItNoiseJob(job: NormalizedJob): boolean {
  const titleAndMeta = `${job.jobTitle} ${job.companyMeta} ${job.jdText.slice(0, 120)}`.toLowerCase();
  const hasSoftwareSignal = STRONG_SOFTWARE_WORDS.some((w) => titleAndMeta.includes(w));
  if (hasSoftwareSignal && !titleAndMeta.includes('实习生') && !titleAndMeta.includes('评测标注') && !titleAndMeta.includes('技术服务岗')) {
    return false;
  }
  return NON_IT_NOISE_PATTERNS.some((kw) => titleAndMeta.includes(kw.toLowerCase()));
}

export function filterCandidateJobs(
  jobs: NormalizedJob[],
  profile: Pick<UserProfile, 'expectedSalary'>,
): { kept: NormalizedJob[]; filteredOutCount: number } {
  const minSalaryK = parseMinSalaryK(profile.expectedSalary);
  const kept: NormalizedJob[] = [];
  let filteredOutCount = 0;

  for (const job of jobs) {
    if (isNonItNoiseJob(job)) {
      filteredOutCount += 1;
      continue;
    }
    const maxK = parseMaxSalaryK(job.salaryRaw);
    if (minSalaryK > 0 && maxK !== null && maxK < minSalaryK) {
      filteredOutCount += 1;
      continue;
    }
    kept.push(job);
  }

  return { kept, filteredOutCount };
}
