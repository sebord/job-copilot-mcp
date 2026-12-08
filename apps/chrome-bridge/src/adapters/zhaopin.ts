import { makeJobDedupKey, type NormalizedJob } from '@job-copilot/core/browser';
import type { DraftFillResult, SiteAdapter } from './types.js';

function pickText(root: ParentNode, selectors: string[]): string {
  for (const sel of selectors) {
    const el = root.querySelector(sel);
    const txt = el?.textContent?.trim();
    if (txt) return txt.replace(/\s+/g, ' ');
  }
  return '';
}

function extractZhaopinJobId(href: string, idx: number): string {
  const m = href.match(/\/([A-Za-z0-9]{10,})\.htm/);
  if (m?.[1]) return m[1];
  return `zl_dom_${idx}_${href.slice(-14).replace(/[^A-Za-z0-9]/g, '') || 'item'}`;
}

export class ZhaopinAdapter implements SiteAdapter {
  readonly platform = 'zhaopin' as const;
  readonly displayName = '智联招聘';

  matchesUrl(url: string): boolean {
    try {
      const u = new URL(url);
      return u.hostname.endsWith('zhaopin.com');
    } catch {
      return false;
    }
  }

  getResumePageUrl(): string {
    return 'https://i.zhaopin.com/resume';
  }

  buildSearchUrl(city?: string, keyword?: string): string {
    const kw = [city, keyword].filter((s) => Boolean(s && s.trim())).join(' ');
    const params = new URLSearchParams();
    if (kw) params.set('kw', kw);
    const qs = params.toString();
    return qs ? `https://sou.zhaopin.com/?${qs}` : 'https://sou.zhaopin.com/';
  }

  detectAuthOrRiskBlock(doc: Document, url: string): string | null {
    if (url.includes('passport.zhaopin.com')) {
      return 'LOGIN_OR_VERIFY_REQUIRED';
    }
    const bodyText = doc.body?.innerText?.slice(0, 600) || '';
    if (bodyText.includes('安全验证') || bodyText.includes('扫码登录')) {
      return 'LOGIN_OR_VERIFY_REQUIRED';
    }
    return null;
  }

  collectJobsFromDocument(doc: Document, pageUrl: string): NormalizedJob[] {
    const cards = Array.from(
      doc.querySelectorAll('.joblist-box__item, .positionlist .job-card, .job-list-item'),
    );
    const now = new Date().toISOString();
    const results: NormalizedJob[] = [];

    cards.forEach((card, idx) => {
      const linkEl = card.querySelector<HTMLAnchorElement>('a.jobinfo__name, a[href*="zhaopin.com"]');
      const href = linkEl?.getAttribute('href') || pageUrl;
      const sourceUrl = href.startsWith('http') ? href : `https://www.zhaopin.com${href}`;
      const externalJobId = extractZhaopinJobId(sourceUrl, idx);

      const jobTitle = pickText(card, ['.jobinfo__name', '.job-title', 'a.jobinfo__name']);
      const companyName = pickText(card, ['.companyinfo__name', '.company-name']);
      if (!jobTitle || !companyName) return;

      const salaryRaw = pickText(card, ['.jobinfo__salary', '.salary']) || '薪资面议';
      const area = pickText(card, ['.jobinfo__other-info-item', '.job-city']);
      const [city = '', district = ''] = area.split(/[·-]/).map((s) => s.trim());
      const companyMeta = pickText(card, ['.companyinfo__tag', '.company-tags']);
      const tags = Array.from(card.querySelectorAll('.jobinfo__tag .joblist-box__item-tag'))
        .map((n) => n.textContent?.trim())
        .filter(Boolean)
        .join(' · ');

      results.push({
        platform: 'zhaopin',
        externalJobId,
        dedupKey: makeJobDedupKey('zhaopin', externalJobId),
        companyName,
        companyMeta,
        jobTitle,
        city,
        district,
        salaryRaw,
        hrActive: pickText(card, ['.hr-active', '.recruiter-status']),
        jdText: tags ? `${jobTitle} | ${salaryRaw} | ${tags}` : `${jobTitle} | ${salaryRaw}`,
        sourceUrl,
        externalCompanyBrief: '',
        collectedAt: now,
      });
    });

    if (results.length === 0) {
      const jobTitle = pickText(doc, ['.summary-plane__title', 'h1.job-name']);
      const companyName = pickText(doc, ['.company__title', '.company-name']);
      const jdText = pickText(doc, ['.describtion__detail-content', '.job-detail']);
      if (jobTitle && companyName && jdText) {
        const externalJobId = extractZhaopinJobId(pageUrl, 0);
        results.push({
          platform: 'zhaopin',
          externalJobId,
          dedupKey: makeJobDedupKey('zhaopin', externalJobId),
          companyName,
          companyMeta: pickText(doc, ['.company__size', '.company-info']),
          jobTitle,
          city: pickText(doc, ['.summary-plane__info li:first-child']),
          district: '',
          salaryRaw: pickText(doc, ['.summary-plane__salary']) || '薪资面议',
          hrActive: '',
          jdText,
          sourceUrl: pageUrl,
          externalCompanyBrief: '',
          collectedAt: now,
        });
      }
    }

    return results;
  }

  probeOnlineResume(doc: Document): string | null {
    const resumeBox = doc.querySelector('.resume-preview, .my-resume-content');
    const text = resumeBox?.textContent?.replace(/\s+/g, ' ').trim() || '';
    return text.length >= 40 ? text : null;
  }

  async prepareGreetingDraft(_doc: Document, icebreaker: string): Promise<DraftFillResult> {
    let copied = false;
    try {
      await navigator.clipboard.writeText(icebreaker);
      copied = true;
    } catch {
      copied = false;
    }
    return {
      filled: false,
      copiedToClipboard: copied,
      message: '已将智联定制开场白/投递附言复制到剪贴板，请在页面确认后手动投递。',
    };
  }
}
