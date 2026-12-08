import type { NormalizedJob } from '@job-copilot/core/browser';
import { parseBossApiJobs, parseBossApiResume } from '../adapters/boss.js';
import { findAdapterByUrl } from '../adapters/registry.js';

interface ContentRequest {
  type: 'DETECT_SITE' | 'COLLECT_PAGE_JOBS' | 'PROBE_RESUME' | 'FILL_DRAFT';
  icebreaker?: string;
}

declare const chrome: {
  runtime: {
    sendMessage: (msg: unknown) => Promise<unknown>;
    onMessage: {
      addListener: (
        cb: (
          req: ContentRequest,
          sender: unknown,
          sendResponse: (res: unknown) => void,
        ) => boolean | void,
      ) => void;
    };
  };
};

// 内存缓存：来自 net-tap.js 的只读 API JSON 监听结果
const netTapJobsMap = new Map<string, NormalizedJob>();
let netTapResumeText: string | null = null;

// 被动静默采集：用户自然浏览/翻页或 API 返回时自动沉淀岗位
let passiveTimer: ReturnType<typeof setTimeout> | null = null;
const pushedKeys = new Set<string>();

function schedulePassiveCollect() {
  if (passiveTimer) clearTimeout(passiveTimer);
  passiveTimer = setTimeout(() => {
    const adapter = findAdapterByUrl(window.location.href);
    if (!adapter) return;
    if (adapter.detectAuthOrRiskBlock(document, window.location.href)) return;
    const domJobs = adapter.collectJobsFromDocument(document, window.location.href);
    const merged = mergeJobs(Array.from(netTapJobsMap.values()), domJobs);
    const fresh = merged.filter((j) => !pushedKeys.has(j.dedupKey));
    if (fresh.length === 0) return;
    fresh.forEach((j) => pushedKeys.add(j.dedupKey));
    void chrome.runtime
      .sendMessage({ type: 'PUSH_JOBS_TO_BRIDGE', jobs: fresh, silent: true })
      .catch(() => undefined);
  }, 2000);
}

function mergeJobs(apiJobs: NormalizedJob[], domJobs: NormalizedJob[]): NormalizedJob[] {
  const map = new Map<string, NormalizedJob>();
  for (const j of domJobs) map.set(j.dedupKey, j);
  // API JSON 字段更干净无字体乱码，优先覆盖同名键
  for (const j of apiJobs) map.set(j.dedupKey, j);
  return Array.from(map.values());
}

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const payload = event.data as { source?: string; url?: string; data?: unknown } | null;
  if (!payload || payload.source !== 'job-copilot-net-tap') return;

  const url = payload.url || '';
  if (url.includes('zhipin.com') || url.includes('zpgeek') || url.includes('joblist')) {
    const jobs = parseBossApiJobs(payload.data);
    if (jobs.length > 0) {
      jobs.forEach((j) => netTapJobsMap.set(j.dedupKey, j));
      schedulePassiveCollect();
    }
    if (url.includes('resume')) {
      const resume = parseBossApiResume(payload.data);
      if (resume) netTapResumeText = resume;
    }
  }
});

if (findAdapterByUrl(window.location.href)) {
  schedulePassiveCollect();
  const observer = new MutationObserver(() => {
    schedulePassiveCollect();
  });
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  }
}

chrome.runtime.onMessage.addListener((req, _sender, sendResponse) => {
  const adapter = findAdapterByUrl(window.location.href);

  if (req.type === 'DETECT_SITE') {
    sendResponse({
      supported: Boolean(adapter),
      platform: adapter?.platform ?? null,
      displayName: adapter?.displayName ?? '未支持站点',
    });
    return false;
  }

  if (!adapter) {
    sendResponse({ ok: false, error: '当前页面暂未匹配已注册招聘平台适配器' });
    return false;
  }

  if (req.type === 'COLLECT_PAGE_JOBS') {
    const blockedReason = adapter.detectAuthOrRiskBlock(document, window.location.href);
    if (blockedReason) {
      sendResponse({
        ok: false,
        platform: adapter.platform,
        blockedReason,
        debug: { pageUrl: window.location.href, pageTitle: document.title },
        error: '检测到需要登录或安全验证，已熔断，请在浏览器页面完成验证后重试。',
      });
      return false;
    }
    const domJobs = adapter.collectJobsFromDocument(document, window.location.href);
    const apiJobs = Array.from(netTapJobsMap.values());
    const jobs = mergeJobs(apiJobs, domJobs);
    sendResponse({
      ok: true,
      platform: adapter.platform,
      jobs,
      debug: {
        pageUrl: window.location.href,
        pageTitle: document.title,
        netTapCount: apiJobs.length,
        domCount: domJobs.length,
      },
    });
    return false;
  }

  if (req.type === 'PROBE_RESUME') {
    const blockedReason = adapter.detectAuthOrRiskBlock(document, window.location.href);
    if (blockedReason) {
      sendResponse({
        ok: false,
        platform: adapter.platform,
        blockedReason,
        debug: { pageUrl: window.location.href, pageTitle: document.title },
        error: '检测到需要登录或安全验证，请先在浏览器登录 Boss/智联后再读取在线简历。',
      });
      return false;
    }
    const domResume = adapter.probeOnlineResume ? adapter.probeOnlineResume(document) : null;
    const rawText = netTapResumeText || domResume;
    sendResponse({
      ok: Boolean(rawText),
      platform: adapter.platform,
      rawText,
      debug: { pageUrl: window.location.href, pageTitle: document.title },
    });
    return false;
  }

  if (req.type === 'FILL_DRAFT') {
    void adapter.prepareGreetingDraft(document, req.icebreaker || '').then((res) => {
      sendResponse({ ok: true, ...res });
    });
    return true;
  }

  return false;
});
