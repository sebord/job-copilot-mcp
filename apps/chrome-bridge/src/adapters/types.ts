import type { NormalizedJob, PlatformId } from '@job-copilot/core/browser';

export interface DraftFillResult {
  filled: boolean;
  copiedToClipboard: boolean;
  message: string;
}

/**
 * 招聘网站适配器 SPI：新增智联/猎聘/拉勾等平台只需实现本接口并在 registry 注册。
 */
export interface SiteAdapter {
  readonly platform: PlatformId;
  readonly displayName: string;
  matchesUrl(url: string): boolean;
  getResumePageUrl(): string;
  buildSearchUrl(city?: string, keyword?: string): string;
  detectAuthOrRiskBlock(doc: Document, url: string): string | null;
  collectJobsFromDocument(doc: Document, pageUrl: string): NormalizedJob[];
  probeOnlineResume?(doc: Document): string | null;
  prepareGreetingDraft(doc: Document, icebreaker: string): Promise<DraftFillResult>;
}
