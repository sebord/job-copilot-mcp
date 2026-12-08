import type { NormalizedJob } from '@job-copilot/core/browser';
import { parseBossApiJobs, parseBossApiResume } from '../adapters/boss.js';
import { findAdapterByUrl } from '../adapters/registry.js';

interface ContentRequest {
  type: 'DETECT_SITE' | 'COLLECT_PAGE_JOBS' | 'PROBE_RESUME' | 'FILL_DRAFT' | 'ENTER_CHAT_AND_FILL_DRAFT';
  icebreaker?: string;
  companyName?: string;
  jobTitle?: string;
  sourceUrl?: string;
  jobId?: string;
}

interface PendingDraftRecord {
  jobId?: string;
  urlId?: string;
  companyName?: string;
  jobTitle?: string;
  sourceUrl?: string;
  icebreaker: string;
  savedAt?: number;
  activatedAt?: number;
}

interface PendingDraftsState {
  byUrlId?: Record<string, PendingDraftRecord>;
  activeChatDraft?: PendingDraftRecord;
}

declare const chrome: {
  storage: {
    local: {
      get: (keys: string[]) => Promise<Record<string, unknown>>;
      set: (items: Record<string, unknown>) => Promise<void>;
    };
  };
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
  void initDraftAssistant();
}

let currentPageDraft: PendingDraftRecord | null = null;
let startChatListenerAttached = false;

function extractUrlJobId(url: string): string | null {
  const m = url.match(/job_detail\/([A-Za-z0-9_-]+)/);
  return m?.[1] ?? null;
}

async function copyTextWithGesture(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

function renderDraftOverlay(
  draft: PendingDraftRecord,
  options: { isChatPage: boolean; filled?: boolean },
): void {
  if (!document.body) return;
  const overlayId = 'job-copilot-draft-overlay';
  let root = document.getElementById(overlayId);
  if (!root) {
    root = document.createElement('div');
    root.id = overlayId;
    document.body.appendChild(root);
  }
  root.style.cssText = [
    'position:fixed',
    'top:72px',
    'right:20px',
    'width:296px',
    'max-width:calc(100vw - 32px)',
    'z-index:2147483647',
    'background:#ffffff',
    'color:#14161b',
    'border:1px solid #e2e5ec',
    'border-radius:12px',
    'box-shadow:0 12px 32px rgba(20,22,27,0.14)',
    'padding:14px 16px',
    'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif',
    'font-size:13px',
    'line-height:1.5',
  ].join(';');

  const statusText = options.filled
    ? '✓ 已自动填入输入框，核对后直接点「发送」或按回车'
    : options.isChatPage
      ? '请点输入框或切回此页自动填入，确认后手动发送'
      : '核对岗位后请亲手点「立即沟通」，弹窗打开后将自动填入';
  const statusColor = options.filled ? '#137333' : '#1a73e8';
  const statusBg = options.filled ? '#e6f4ea' : '#e8f0fe';

  root.replaceChildren();

  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;';
  const title = document.createElement('strong');
  title.style.cssText = 'font-size:13px;color:#14161b;';
  title.textContent = 'Job Copilot · 定制破冰草稿';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.textContent = '×';
  closeBtn.style.cssText =
    'border:none;background:transparent;font-size:18px;line-height:1;color:#5f6368;cursor:pointer;padding:0 4px;';
  closeBtn.onclick = () => root?.remove();
  header.append(title, closeBtn);

  const meta = document.createElement('div');
  meta.style.cssText = 'font-size:12px;color:#5f6368;margin-bottom:8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
  meta.textContent = [draft.companyName, draft.jobTitle].filter(Boolean).join(' · ') || '当前选中岗位';

  const badge = document.createElement('div');
  badge.style.cssText = `font-size:12px;color:${statusColor};background:${statusBg};padding:6px 8px;border-radius:8px;margin-bottom:8px;`;
  badge.textContent = statusText;

  const preview = document.createElement('div');
  preview.style.cssText =
    'font-size:12px;color:#202124;background:#f5f4f0;border:1px solid #e6e4de;border-radius:8px;padding:8px 10px;margin-bottom:10px;max-height:96px;overflow-y:auto;';
  preview.textContent = draft.icebreaker;

  const actions = document.createElement('div');
  actions.style.cssText = 'display:flex;gap:8px;align-items:center;';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.textContent = '📋 一键复制话术';
  copyBtn.style.cssText =
    'flex:1;padding:7px 10px;border:none;border-radius:8px;background:#14161b;color:#ffffff;font-size:12px;font-weight:600;cursor:pointer;';
  copyBtn.onclick = async () => {
    const ok = await copyTextWithGesture(draft.icebreaker);
    copyBtn.textContent = ok ? '✓ 已复制' : '请手动选中上方文字复制';
    setTimeout(() => {
      copyBtn.textContent = '📋 一键复制话术';
    }, 1800);
  };
  actions.appendChild(copyBtn);

  if (options.isChatPage || options.filled) {
    const fillBtn = document.createElement('button');
    fillBtn.type = 'button';
    fillBtn.textContent = '✨ 重新填入输入框';
    fillBtn.style.cssText =
      'padding:7px 10px;border:1px solid #d2d6df;border-radius:8px;background:#ffffff;color:#14161b;font-size:12px;font-weight:500;cursor:pointer;';
    fillBtn.onclick = async () => {
      const adapter = findAdapterByUrl(window.location.href);
      if (!adapter) return;
      const res = await adapter.prepareGreetingDraft(document, draft.icebreaker);
      renderDraftOverlay(draft, { isChatPage: options.isChatPage, filled: res.filled });
    };
    actions.appendChild(fillBtn);
  }

  root.append(header, meta, badge, preview, actions);
}

function attachStartChatTracker(): void {
  if (startChatListenerAttached) return;
  startChatListenerAttached = true;
  document.addEventListener(
    'click',
    (event) => {
      if (!currentPageDraft) return;
      const target = event.target as HTMLElement | null;
      const clickable = target?.closest?.('a, button, .btn-startchat') as HTMLElement | null;
      const label = (clickable?.textContent || '').trim();
      if (
        clickable &&
        (clickable.classList.contains('btn-startchat') ||
          label.includes('立即沟通') ||
          label.includes('继续沟通'))
      ) {
        const draftToActivate = { ...currentPageDraft, activatedAt: Date.now() };
        void chrome.storage.local
          .get(['jobCopilotPendingDrafts'])
          .then((res) => {
            const state = (res.jobCopilotPendingDrafts || {}) as PendingDraftsState;
            return chrome.storage.local.set({
              jobCopilotPendingDrafts: {
                byUrlId: state.byUrlId || {},
                activeChatDraft: draftToActivate,
              },
            });
          })
          .catch(() => undefined);
      }
    },
    true,
  );
}

let userEditedInput = false;
let userEditTrackerAttached = false;

function attachUserEditTracker(): void {
  if (userEditTrackerAttached) return;
  userEditTrackerAttached = true;
  document.addEventListener(
    'keydown',
    (event) => {
      const target = event.target as HTMLElement | null;
      if (!target || target.closest('#job-copilot-draft-overlay')) return;
      if (target.isContentEditable || target.tagName === 'TEXTAREA') {
        userEditedInput = true;
      }
    },
    true,
  );
}

function chatAlreadyContainsDraft(icebreaker: string): boolean {
  const prefix = icebreaker.trim().slice(0, 16);
  if (!prefix) return false;
  const msgNodes = Array.from(
    document.querySelectorAll<HTMLElement>('.message-content, .chat-message, .msg-text, .text'),
  );
  return msgNodes.some(
    (el) => !el.closest('#job-copilot-draft-overlay') && (el.textContent || '').includes(prefix),
  );
}

function isChatEditorEmpty(): boolean {
  const nodes = Array.from(
    document.querySelectorAll<HTMLElement>(
      '#boss-chat-editor-input, #chat-input, .chat-input, [contenteditable="true"], textarea',
    ),
  ).filter((el) => !el.closest('#job-copilot-draft-overlay'));
  for (const el of nodes) {
    const val = ('value' in el ? (el as HTMLTextAreaElement).value : el.textContent) || '';
    if (val.trim().length > 0) return false;
  }
  return true;
}

function isChatRoute(): boolean {
  const url = window.location.href;
  return url.includes('/web/geek/chat') || url.includes('/chat');
}

function hasVisibleInlineChatModalEditor(): boolean {
  const nodes = Array.from(
    document.querySelectorAll<HTMLElement>(
      '.dialog-wrap textarea, .greet-boss-dialog textarea, .boss-dialog textarea, .dialog-wrap [contenteditable="true"], textarea[placeholder*="请简短描述"]',
    ),
  );
  return nodes.some((el) => {
    const rect = el.getBoundingClientRect();
    return rect.width >= 40 && rect.height >= 18;
  });
}

async function tryRefillIfNeeded(draft: PendingDraftRecord): Promise<void> {
  if (userEditedInput || chatAlreadyContainsDraft(draft.icebreaker)) return;
  if (!isChatEditorEmpty()) return;
  const adapter = findAdapterByUrl(window.location.href);
  if (!adapter) return;
  const res = await adapter.prepareGreetingDraft(document, draft.icebreaker);
  if (res.filled) {
    renderDraftOverlay(draft, { isChatPage: isChatRoute(), filled: true });
  }
}

async function pollAndFillChatInput(draft: PendingDraftRecord): Promise<void> {
  const adapter = findAdapterByUrl(window.location.href);
  if (!adapter) return;
  attachUserEditTracker();
  let attempts = 0;
  const maxAttempts = 40;
  const timer = setInterval(async () => {
    attempts += 1;
    if (userEditedInput || chatAlreadyContainsDraft(draft.icebreaker)) {
      clearInterval(timer);
      return;
    }
    const fillRes = await adapter.prepareGreetingDraft(document, draft.icebreaker);
    if (fillRes.filled) {
      clearInterval(timer);
      renderDraftOverlay(draft, { isChatPage: isChatRoute(), filled: true });
      [700, 1600, 3000].forEach((delay) => {
        setTimeout(() => {
          void tryRefillIfNeeded(draft);
        }, delay);
      });
    } else if (attempts >= maxAttempts) {
      clearInterval(timer);
      renderDraftOverlay(draft, { isChatPage: isChatRoute(), filled: false });
    }
  }, 400);
}

async function enterBossChatFromJobPage(
  draft: PendingDraftRecord,
): Promise<{ entered: boolean; blocked?: boolean }> {
  const adapter = findAdapterByUrl(window.location.href);
  if (!adapter) return { entered: false };
  const blockedReason = adapter.detectAuthOrRiskBlock(document, window.location.href);
  if (blockedReason) {
    renderDraftOverlay(draft, { isChatPage: false });
    const badge = document.querySelector('#job-copilot-draft-overlay div:nth-child(3)');
    if (badge) {
      badge.textContent = '⚠ 检测到登录或安全验证，已暂停自动进聊天页';
    }
    return { entered: false, blocked: true };
  }

  let btn = document.querySelector<HTMLElement>('.btn-startchat, a.btn-startchat, .job-op .btn-startchat');
  if (!btn) {
    const candidates = Array.from(document.querySelectorAll<HTMLElement>('a, button'));
    btn =
      candidates.find((el) => {
        const txt = (el.textContent || '').trim();
        return txt === '立即沟通' || txt === '继续沟通';
      }) ?? null;
  }
  if (!btn) {
    renderDraftOverlay(draft, { isChatPage: false });
    return { entered: false };
  }

  const stateRes = await chrome.storage.local
    .get(['jobCopilotPendingDrafts'])
    .catch(() => ({}) as Record<string, unknown>);
  const state = (stateRes.jobCopilotPendingDrafts || {}) as PendingDraftsState;
  await chrome.storage.local
    .set({
      jobCopilotPendingDrafts: {
        byUrlId: state.byUrlId || {},
        activeChatDraft: { ...draft, activatedAt: Date.now() },
      },
    })
    .catch(() => undefined);

  btn.click();
  void pollAndFillChatInput(draft);

  let dialogAttempts = 0;
  const dialogTimer = setInterval(() => {
    dialogAttempts += 1;
    if (!window.location.href.includes('/job_detail/') || dialogAttempts > 12) {
      clearInterval(dialogTimer);
      return;
    }
    if (!isChatEditorEmpty() || hasVisibleInlineChatModalEditor()) {
      clearInterval(dialogTimer);
      return;
    }
    const dialogLinks = Array.from(
      document.querySelectorAll<HTMLElement>('.greet-boss-dialog a, .dialog-wrap a, .dialog-wrap button'),
    );
    const goChat = dialogLinks.find((el) => {
      const txt = (el.textContent || '').trim();
      const href = el.getAttribute('href') || '';
      return txt.includes('继续沟通') || txt.includes('去聊天') || href.includes('/web/geek/chat');
    });
    if (goChat) {
      clearInterval(dialogTimer);
      goChat.click();
    }
  }, 400);

  return { entered: true };
}

function handleTabFocusFill(): void {
  if (!currentPageDraft) return;
  void tryRefillIfNeeded(currentPageDraft);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    handleTabFocusFill();
  }
});
window.addEventListener('focus', () => {
  handleTabFocusFill();
});

let lastTrackedHref = window.location.href;
let chatFilledForHref = '';

async function initDraftAssistant(): Promise<void> {
  const url = window.location.href;
  const tabDraftRes = (await chrome.runtime
    .sendMessage({ type: 'GET_TAB_DRAFT', url })
    .catch(() => null)) as { ok?: boolean; draft?: PendingDraftRecord | null } | null;

  const res = await chrome.storage.local
    .get(['jobCopilotPendingDrafts'])
    .catch(() => ({}) as Record<string, unknown>);
  const state = (res.jobCopilotPendingDrafts || {}) as PendingDraftsState;
  const isChatPage = url.includes('/web/geek/chat') || url.includes('/chat');

  if (isChatPage) {
    const active = tabDraftRes?.draft || state.activeChatDraft;
    if (!active?.icebreaker) return;
    if (active.activatedAt && Date.now() - active.activatedAt > 15 * 60 * 1000) return;
    currentPageDraft = active;
    if (chatFilledForHref !== url) {
      chatFilledForHref = url;
      renderDraftOverlay(active, { isChatPage: true, filled: false });
      await pollAndFillChatInput(active);
    }
    return;
  }

  const urlId = extractUrlJobId(url);
  const resolved = tabDraftRes?.draft || (urlId ? state.byUrlId?.[urlId] : undefined);
  if (resolved) {
    currentPageDraft = resolved;
    renderDraftOverlay(currentPageDraft, { isChatPage: false });
    attachStartChatTracker();
    if (hasVisibleInlineChatModalEditor()) {
      void tryRefillIfNeeded(currentPageDraft);
    }
  }
}

setInterval(() => {
  if (window.location.href !== lastTrackedHref) {
    lastTrackedHref = window.location.href;
    if (
      (lastTrackedHref.includes('/web/geek/chat') || lastTrackedHref.includes('/chat')) &&
      currentPageDraft &&
      chatFilledForHref !== lastTrackedHref
    ) {
      chatFilledForHref = lastTrackedHref;
      void pollAndFillChatInput(currentPageDraft);
    }
  }
}, 800);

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

  if (req.type === 'ENTER_CHAT_AND_FILL_DRAFT') {
    const icebreaker = req.icebreaker || '';
    const incoming: PendingDraftRecord = {
      jobId: req.jobId || extractUrlJobId(req.sourceUrl || window.location.href) || undefined,
      companyName: req.companyName,
      jobTitle: req.jobTitle,
      sourceUrl: req.sourceUrl || window.location.href,
      icebreaker,
    };
    currentPageDraft = incoming;
    attachStartChatTracker();
    const isChatPage =
      window.location.href.includes('/web/geek/chat') || window.location.href.includes('/chat');
    if (isChatPage) {
      chatFilledForHref = window.location.href;
      renderDraftOverlay(incoming, { isChatPage: true, filled: false });
      void pollAndFillChatInput(incoming).then(() => {
        sendResponse({ ok: true, isChatPage: true });
      });
      return true;
    }
    renderDraftOverlay(incoming, { isChatPage: false });
    void enterBossChatFromJobPage(incoming).then((enterRes) => {
      sendResponse({ ok: !enterRes.blocked, ...enterRes });
    });
    return true;
  }

  if (req.type === 'FILL_DRAFT') {
    const icebreaker = req.icebreaker || '';
    const incoming: PendingDraftRecord = {
      jobId: req.jobId || extractUrlJobId(req.sourceUrl || window.location.href) || undefined,
      companyName: req.companyName,
      jobTitle: req.jobTitle,
      sourceUrl: req.sourceUrl || window.location.href,
      icebreaker,
    };
    currentPageDraft = incoming;
    attachStartChatTracker();
    const isChatPage =
      window.location.href.includes('/web/geek/chat') || window.location.href.includes('/chat');
    void adapter.prepareGreetingDraft(document, icebreaker).then((res) => {
      renderDraftOverlay(incoming, { isChatPage, filled: res.filled });
      sendResponse({ ok: true, ...res });
    });
    return true;
  }

  return false;
});
