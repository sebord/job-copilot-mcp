import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  JobAnalysisResultSchema,
  NormalizedJobSchema,
  type JobAnalysisResult,
  type NormalizedJob,
} from '../schemas/job.js';
import type { PlatformId } from '../schemas/platform.js';
import { UserProfileSchema, type UserProfile } from '../schemas/profile.js';

export interface ListJobsFilter {
  platform?: PlatformId | 'all';
  city?: string;
  limit?: number;
}

/**
 * 纯本地 JSON 文件存储，确保求职者简历、岗位池与 Bridge Token 绝不离开本机。
 */
export class LocalStore {
  public readonly rootDir: string;
  public readonly profilePath: string;
  public readonly jobsPath: string;
  public readonly analysesPath: string;
  public readonly tokenPath: string;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(rootDir?: string) {
    this.rootDir = rootDir || process.env.JOB_COPILOT_HOME || join(homedir(), '.job-copilot');
    this.profilePath = join(this.rootDir, 'profile.json');
    this.jobsPath = join(this.rootDir, 'jobs.json');
    this.analysesPath = join(this.rootDir, 'analyses.json');
    this.tokenPath = join(this.rootDir, 'bridge-token');
  }

  private async ensureDir(): Promise<void> {
    await mkdir(this.rootDir, { recursive: true, mode: 0o700 });
  }

  private withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeChain.then(fn, fn);
    this.writeChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
    await rename(tmpPath, filePath);
  }

  private async readJsonSafe<T>(filePath: string, fallback: T): Promise<T> {
    try {
      const raw = await readFile(filePath, 'utf8');
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  async getOrCreateBridgeToken(): Promise<string> {
    await this.ensureDir();
    try {
      const existing = (await readFile(this.tokenPath, 'utf8')).trim();
      if (existing.length >= 32) return existing;
    } catch {
      // 文件不存在则生成新随机令牌
    }
    const token = randomBytes(32).toString('hex');
    await writeFile(this.tokenPath, `${token}\n`, { mode: 0o600 });
    await chmod(this.tokenPath, 0o600).catch(() => undefined);
    return token;
  }

  async getProfile(): Promise<UserProfile | null> {
    const data = await this.readJsonSafe<unknown>(this.profilePath, null);
    if (!data) return null;
    const parsed = UserProfileSchema.safeParse(data);
    return parsed.success ? parsed.data : null;
  }

  async saveProfile(profile: UserProfile): Promise<UserProfile> {
    return this.withWriteLock(async () => {
      await this.ensureDir();
      const validated = UserProfileSchema.parse(profile);
      await this.writeJsonAtomic(this.profilePath, validated);
      return validated;
    });
  }

  async upsertJobs(incoming: NormalizedJob[]): Promise<{ added: number; updated: number; total: number }> {
    return this.withWriteLock(async () => {
      await this.ensureDir();
      const existingList = await this.listJobs();
      const map = new Map<string, NormalizedJob>();
      for (const item of existingList) {
        map.set(item.dedupKey, item);
      }

      let added = 0;
      let updated = 0;
      for (const raw of incoming) {
        const parsed = NormalizedJobSchema.safeParse(raw);
        if (!parsed.success) continue;
        const job = parsed.data;
        if (map.has(job.dedupKey)) {
          updated += 1;
        } else {
          added += 1;
        }
        map.set(job.dedupKey, job);
      }

      const merged = Array.from(map.values()).sort((a, b) =>
        b.collectedAt.localeCompare(a.collectedAt),
      );
      await this.writeJsonAtomic(this.jobsPath, merged);
      return { added, updated, total: merged.length };
    });
  }

  async listJobs(filter: ListJobsFilter = {}): Promise<NormalizedJob[]> {
    const rawList = await this.readJsonSafe<unknown[]>(this.jobsPath, []);
    const valid: NormalizedJob[] = [];
    for (const item of rawList) {
      const parsed = NormalizedJobSchema.safeParse(item);
      if (parsed.success) valid.push(parsed.data);
    }

    let filtered = valid;
    if (filter.platform && filter.platform !== 'all') {
      filtered = filtered.filter((j) => j.platform === filter.platform);
    }
    if (filter.city && filter.city.trim()) {
      const needle = filter.city.trim();
      filtered = filtered.filter((j) => j.city.includes(needle) || j.district.includes(needle));
    }
    if (filter.limit && filter.limit > 0) {
      filtered = filtered.slice(0, filter.limit);
    }
    return filtered;
  }

  async saveAnalyses(results: JobAnalysisResult[]): Promise<void> {
    return this.withWriteLock(async () => {
      await this.ensureDir();
      const validated = results.map((r) => JobAnalysisResultSchema.parse(r));
      await this.writeJsonAtomic(this.analysesPath, validated);
    });
  }

  async listAnalyses(): Promise<JobAnalysisResult[]> {
    const rawList = await this.readJsonSafe<unknown[]>(this.analysesPath, []);
    const valid: JobAnalysisResult[] = [];
    for (const item of rawList) {
      const parsed = JobAnalysisResultSchema.safeParse(item);
      if (parsed.success) valid.push(parsed.data);
    }
    return valid;
  }
}
