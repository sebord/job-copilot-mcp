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

function extractBossJobId(href: string, idx: number): string {
  const m = href.match(/job_detail\/([A-Za-z0-9_-]+)/);
  if (m?.[1]) return m[1];
  return `boss_dom_${idx}_${href.slice(-16).replace(/[^A-Za-z0-9]/g, '') || 'item'}`;
}

const BOSS_CITY_CODES: Record<string, string> = {
  全国: '100010000',
  北京: '101010100',
  上海: '101020100',
  广州: '101280100',
  深圳: '101280600',
  杭州: '101210100',
  成都: '101270100',
  南京: '101190100',
  武汉: '101200100',
  西安: '101110100',
  苏州: '101190400',
  重庆: '101040100',
};

export class BossZhipinAdapter implements SiteAdapter {
  readonly platform = 'boss' as const;
  readonly displayName = 'BOSS直聘';

  matchesUrl(url: string): boolean {
    try {
      const u = new URL(url);
      return u.hostname.endsWith('zhipin.com');
    } catch {
      return false;
    }
  }

  getResumePageUrl(): string {
    return 'https://www.zhipin.com/web/geek/resume';
  }

  buildSearchUrl(city?: string, keyword?: string): string {
    const cleanCity = (city || '').trim();
    const cityCode = BOSS_CITY_CODES[cleanCity] || '100010000';
    const params = new URLSearchParams({ city: cityCode });
    if (keyword && keyword.trim()) {
      params.set('query', keyword.trim());
    }
    return `https://www.zhipin.com/web/geek/jobs?${params.toString()}`;
  }

  detectAuthOrRiskBlock(doc: Document, url: string): string | null {
    if (url.includes('/web/user/') || url.includes('safe/verify')) {
      return 'LOGIN_OR_VERIFY_REQUIRED';
    }
    const bodyText = doc.body?.innerText?.slice(0, 600) || '';
    if (
      bodyText.includes('安全验证') ||
      bodyText.includes('请先登录') ||
      bodyText.includes('扫码登录') ||
      bodyText.includes('账号存在异常')
    ) {
      return 'LOGIN_OR_VERIFY_REQUIRED';
    }
    return null;
  }

  collectJobsFromDocument(doc: Document, pageUrl: string): NormalizedJob[] {
    let cards = Array.from(
      doc.querySelectorAll(
        '.job-card-wrapper, li.job-card-box, .rec-job-list li, .search-job-result .job-list-box > li',
      ),
    );
    // 语义锚点兜底：按 job_detail 链接向上定位卡片，免疫 Boss 样式类名变更
    if (cards.length === 0) {
      const seenCards = new Set<Element>();
      doc.querySelectorAll<HTMLAnchorElement>('a[href*="job_detail"]').forEach((a) => {
        const container = a.closest('li, [class*="card"], [class*="job-box"], [class*="job-item"]');
        if (container && !seenCards.has(container)) {
          seenCards.add(container);
          cards.push(container);
        }
      });
    }
    const now = new Date().toISOString();
    const results: NormalizedJob[] = [];

    cards.forEach((card, idx) => {
      const linkEl = card.querySelector<HTMLAnchorElement>('a.job-card-left, a[href*="job_detail"]');
      const href = linkEl?.getAttribute('href') || pageUrl;
      const sourceUrl = href.startsWith('http') ? href : `https://www.zhipin.com${href}`;
      const externalJobId = extractBossJobId(sourceUrl, idx);
      const jobTitle =
        pickText(card, ['.job-name', '.job-title', 'a.job-name', 'a[href*="job_detail"]']) ||
        linkEl?.textContent?.trim() ||
        '';
      const companyName = pickText(card, [
        '.company-name a',
        '.company-name',
        '.boss-name',
        '.info-company .name',
        '[class*="company-name"]',
      ]);
      if (!jobTitle || !companyName) return;

      const salaryRaw = pickText(card, ['.salary', '.job-salary']) || '薪资面议';
      const area = pickText(card, ['.job-area', '.company-location']);
      const [city = '', district = ''] = area.split('·').map((s) => s.trim());
      const companyTags = Array.from(card.querySelectorAll('.company-tag-list li, .tag-list li'))
        .map((n) => n.textContent?.trim())
        .filter(Boolean)
        .join(' · ');
      const hrActive = pickText(card, ['.boss-online-tag', '.info-public']);

      results.push({
        platform: 'boss',
        externalJobId,
        dedupKey: makeJobDedupKey('boss', externalJobId),
        companyName,
        companyMeta: companyTags,
        jobTitle,
        city,
        district,
        salaryRaw,
        hrActive,
        jdText: `${jobTitle} | ${salaryRaw} | ${companyTags || '见详情页'}`,
        sourceUrl,
        externalCompanyBrief: '',
        collectedAt: now,
      });
    });

    // 若当前在独立岗位详情页且未匹配列表卡片，则兜底抓取单条详情
    if (results.length === 0 && pageUrl.includes('job_detail')) {
      const jobTitle = pickText(doc, ['.job-primary .name h1', '.info-primary .name h1']);
      const companyName = pickText(doc, ['.company-info .name', '.sider-company .company-name']);
      const jdText = pickText(doc, ['.job-sec-text', '.detail-content']);
      if (jobTitle && companyName && jdText) {
        const externalJobId = extractBossJobId(pageUrl, 0);
        results.push({
          platform: 'boss',
          externalJobId,
          dedupKey: makeJobDedupKey('boss', externalJobId),
          companyName,
          companyMeta: pickText(doc, ['.sider-company p']),
          jobTitle,
          city: pickText(doc, ['.text-city']),
          district: '',
          salaryRaw: pickText(doc, ['.job-primary .salary', '.salary']) || '薪资面议',
          hrActive: pickText(doc, ['.boss-active-time']),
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
    const selectors = [
      '.resume-box',
      '.geek-resume',
      '.resume-content',
      '.resume-detail',
      '#main .resume',
      '[class*="resume-panel"]',
    ];
    for (const sel of selectors) {
      const box = doc.querySelector(sel);
      const text = box?.textContent?.replace(/\s+/g, ' ').trim() || '';
      if (text.length >= 40) return text;
    }
    const mainText = doc.querySelector('#main, main')?.textContent?.replace(/\s+/g, ' ').trim() || '';
    if (mainText.length >= 80) return mainText;
    if (doc.location?.href.includes('/resume')) {
      const bodyText = doc.body?.innerText?.replace(/\s+/g, ' ').trim() || '';
      if (bodyText.length >= 80) return bodyText;
    }
    return null;
  }

  private findBossChatInputInDoc(doc: Document): HTMLTextAreaElement | HTMLElement | null {
    const selectors = [
      'textarea[placeholder*="请简短描述"]',
      'textarea[placeholder*="描述"]',
      '.greet-boss-dialog textarea',
      '.dialog-wrap textarea',
      '.boss-dialog textarea',
      '.boss-popup textarea',
      '.dialog-wrap [contenteditable="true"]',
      '#boss-chat-editor-input',
      '#chat-input',
      '.chat-input[contenteditable="true"]',
      '.chat-input',
      '.chat-editor [contenteditable="true"]',
      '.message-controls [contenteditable="true"]',
      '.chat-conversation [contenteditable="true"]',
      'div[contenteditable="true"][id*="chat"]',
      'textarea.input-area',
      '.message-controls textarea',
      '.chat-op textarea',
    ];
    for (const sel of selectors) {
      const nodes = Array.from(doc.querySelectorAll<HTMLElement>(sel));
      for (const el of nodes) {
        if (el.closest('#job-copilot-draft-overlay')) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width >= 40 && rect.height >= 18) {
          return el;
        }
      }
    }

    const candidates = Array.from(
      doc.querySelectorAll<HTMLElement>('[contenteditable="true"], textarea'),
    ).filter((el) => {
      if (el.closest('#job-copilot-draft-overlay')) return false;
      const style = doc.defaultView?.getComputedStyle(el);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
      const rect = el.getBoundingClientRect();
      return rect.width >= 160 && rect.height >= 24;
    });
    if (candidates.length > 0) {
      candidates.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom);
      return candidates[0];
    }

    const iframes = Array.from(doc.querySelectorAll('iframe'));
    for (const frame of iframes) {
      try {
        if (frame.contentDocument) {
          const hit = this.findBossChatInputInDoc(frame.contentDocument);
          if (hit) return hit;
        }
      } catch {
        // 忽略跨域 iframe
      }
    }
    return null;
  }

  private fillEditorElement(
    doc: Document,
    input: HTMLTextAreaElement | HTMLElement,
    icebreaker: string,
  ): boolean {
    input.focus();
    if (input instanceof HTMLTextAreaElement || 'value' in input) {
      const ta = input as HTMLTextAreaElement;
      const protoSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (protoSetter) {
        protoSetter.call(ta, icebreaker);
      } else {
        ta.value = icebreaker;
      }
    } else {
      try {
        const sel = doc.getSelection?.();
        if (sel) {
          const range = doc.createRange();
          range.selectNodeContents(input);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } catch {
        // 忽略选区失败
      }
      let inserted = false;
      try {
        inserted = Boolean(doc.execCommand?.('insertText', false, icebreaker));
      } catch {
        inserted = false;
      }
      if (!inserted || (input.textContent || '').trim() !== icebreaker.trim()) {
        input.textContent = icebreaker;
        try {
          const sel = doc.getSelection?.();
          if (sel) {
            const range = doc.createRange();
            range.selectNodeContents(input);
            range.collapse(false);
            sel.removeAllRanges();
            sel.addRange(range);
          }
        } catch {
          // 忽略光标移动失败
        }
      }
    }

    try {
      input.dispatchEvent(new Event('compositionend', { bubbles: true }));
      input.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          inputType: 'insertText',
          data: icebreaker,
        }),
      );
    } catch {
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: ' ' }));

    const current = ('value' in input ? (input as HTMLTextAreaElement).value : input.textContent) || '';
    return current.trim().length > 0;
  }

  async prepareGreetingDraft(doc: Document, icebreaker: string): Promise<DraftFillResult> {
    let copied = false;
    try {
      await navigator.clipboard.writeText(icebreaker);
      copied = true;
    } catch {
      copied = false;
    }

    const input = this.findBossChatInputInDoc(doc);
    let filled = false;
    if (input) {
      filled = this.fillEditorElement(doc, input, icebreaker);
    }

    return {
      filled,
      copiedToClipboard: copied,
      message: filled
        ? '已填充破冰话术到输入框，请人工核对后手动点击发送。'
        : '已将定制破冰话术复制到剪贴板，请打开沟通窗口粘贴并确认发送。',
    };
  }
}

/**
 * 解析 Boss 内部职位列表 JSON（zpData.jobList），免疫前端字体反爬与类名混淆。
 */
export function parseBossApiJobs(payload: unknown): NormalizedJob[] {
  if (!payload || typeof payload !== 'object') return [];
  const zpData = (payload as { zpData?: Record<string, unknown> }).zpData;
  if (!zpData) return [];

  const list = Array.isArray(zpData.jobList) ? zpData.jobList : [];
  const now = new Date().toISOString();
  const out: NormalizedJob[] = [];

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const externalJobId = String(item.encryptJobId || '').trim();
    const jobTitle = String(item.jobName || '').trim();
    const companyName = String(item.brandName || '').trim();
    if (!externalJobId || !jobTitle || !companyName) continue;

    const salaryRaw = String(item.salaryDesc || '薪资面议');
    const city = String(item.cityName || '');
    const district = [item.areaDistrict, item.businessDistrict]
      .filter((v) => typeof v === 'string' && v.trim())
      .join('·');
    const companyMeta = [item.brandStageName, item.brandScaleName, item.brandIndustry]
      .filter((v) => typeof v === 'string' && v.trim())
      .join(' · ');
    const labels = Array.isArray(item.jobLabels) ? item.jobLabels.map(String) : [];
    const skills = Array.isArray(item.skills) ? item.skills.map(String) : [];
    const welfare = Array.isArray(item.welfareList) ? item.welfareList.map(String) : [];
    const hrActive = [item.bossName, item.bossTitle, item.bossOnline ? '在线' : '']
      .filter((v) => typeof v === 'string' && v.trim())
      .join(' · ');

    const jdSummary = [
      `${jobTitle} (${salaryRaw})`,
      labels.length ? `要求: ${labels.join(' / ')}` : '',
      skills.length ? `技能: ${skills.join(', ')}` : '',
      welfare.length ? `福利: ${welfare.join(', ')}` : '',
      companyMeta ? `公司: ${companyMeta}` : '',
    ]
      .filter(Boolean)
      .join(' | ');

    out.push({
      platform: 'boss',
      externalJobId,
      dedupKey: makeJobDedupKey('boss', externalJobId),
      companyName,
      companyMeta,
      jobTitle,
      city,
      district,
      salaryRaw,
      hrActive,
      jdText: jdSummary,
      sourceUrl: `https://www.zhipin.com/job_detail/${externalJobId}.html`,
      externalCompanyBrief: '',
      collectedAt: now,
    });
  }

  // 单条岗位详情接口 zpData.jobInfo + zpData.brandComInfo
  if (out.length === 0 && zpData.jobInfo && typeof zpData.jobInfo === 'object') {
    const info = zpData.jobInfo as Record<string, unknown>;
    const brand = (zpData.brandComInfo && typeof zpData.brandComInfo === 'object'
      ? zpData.brandComInfo
      : {}) as Record<string, unknown>;
    const externalJobId = String(info.encryptId || '').trim();
    const jobTitle = String(info.jobName || '').trim();
    const companyName = String(brand.brandName || '').trim();
    const postDesc = String(info.postDescription || '').trim();
    if (externalJobId && jobTitle && companyName && postDesc) {
      out.push({
        platform: 'boss',
        externalJobId,
        dedupKey: makeJobDedupKey('boss', externalJobId),
        companyName,
        companyMeta: [brand.stageName, brand.scaleName, brand.industryName].filter(Boolean).join(' · '),
        jobTitle,
        city: String(info.locationName || ''),
        district: String(info.address || ''),
        salaryRaw: String(info.salaryDesc || '薪资面议'),
        hrActive: '',
        jdText: postDesc,
        sourceUrl: `https://www.zhipin.com/job_detail/${externalJobId}.html`,
        externalCompanyBrief: '',
        collectedAt: now,
      });
    }
  }

  return out;
}

function collectStrings(node: unknown, depth = 0, out: string[] = []): string[] {
  if (depth > 5 || node == null) return out;
  if (typeof node === 'string') {
    const s = node.replace(/\s+/g, ' ').trim();
    if (s.length >= 2 && !s.startsWith('http')) out.push(s);
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectStrings(item, depth + 1, out);
    return out;
  }
  if (typeof node === 'object') {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k.toLowerCase().includes('url') || k.toLowerCase().includes('avatar')) continue;
      collectStrings(v, depth + 1, out);
    }
  }
  return out;
}

/**
 * 解析 Boss 在线简历接口返回的 zpData 文本块。
 */
export function parseBossApiResume(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const zpData = (payload as { zpData?: unknown }).zpData;
  if (!zpData || typeof zpData !== 'object') return null;
  // 避免把职位列表误识别成简历
  if ('jobList' in (zpData as Record<string, unknown>)) return null;
  const strings = collectStrings(zpData);
  const joined = Array.from(new Set(strings)).join('\n');
  return joined.length >= 60 ? joined : null;
}
