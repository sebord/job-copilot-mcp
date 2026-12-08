declare const chrome: {
  storage: {
    local: {
      get: (keys: string[]) => Promise<Record<string, unknown>>;
      set: (items: Record<string, unknown>) => Promise<void>;
    };
  };
  tabs: {
    query: (q: { active: boolean; currentWindow: boolean }) => Promise<Array<{ id?: number }>>;
    sendMessage: (tabId: number, msg: unknown) => Promise<Record<string, unknown>>;
  };
  runtime: {
    sendMessage: (msg: unknown) => Promise<Record<string, unknown>>;
  };
};

async function getActiveTabId(): Promise<number | null> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0]?.id ?? null;
}

function setMsg(text: string) {
  const el = document.getElementById('actionMsg');
  if (el) el.textContent = text;
}

function setConnBadge(ok: boolean) {
  const badge = document.getElementById('connBadge');
  if (!badge) return;
  badge.textContent = ok ? '已连接' : '未连接';
  badge.className = 'badge ' + (ok ? 'ok' : 'off');
}

async function init() {
  const cfg = await chrome.storage.local.get(['bridgePort', 'bridgeToken']);
  const inpPort = document.getElementById('inpPort') as HTMLInputElement;
  const inpToken = document.getElementById('inpToken') as HTMLInputElement;
  if (cfg.bridgePort) inpPort.value = String(cfg.bridgePort);
  if (typeof cfg.bridgeToken === 'string') inpToken.value = cfg.bridgeToken;

  const status = await chrome.runtime.sendMessage({ type: 'GET_STATUS' }).catch(() => ({ connected: false }));
  setConnBadge(Boolean(status.connected));

  const tabId = await getActiveTabId();
  if (tabId) {
    const site = await chrome.tabs.sendMessage(tabId, { type: 'DETECT_SITE' }).catch(() => null);
    const siteNameEl = document.getElementById('siteName');
    if (siteNameEl) {
      siteNameEl.textContent = site?.supported ? String(site.displayName) : '非支持的招聘页';
    }
  }
}

document.getElementById('btnSave')?.addEventListener('click', async () => {
  const port = Number((document.getElementById('inpPort') as HTMLInputElement).value || 17890);
  const token = (document.getElementById('inpToken') as HTMLInputElement).value.trim();
  await chrome.storage.local.set({ bridgePort: port, bridgeToken: token });
  const res = await chrome.runtime.sendMessage({ type: 'RECONNECT' });
  setConnBadge(Boolean(res.connected));
  setMsg(res.connected ? '已连上本地 Agent MCP Server。' : '连接失败：请确认 Agent 已启动且 token 正确。');
});

document.getElementById('btnCollect')?.addEventListener('click', async () => {
  const tabId = await getActiveTabId();
  if (!tabId) return;
  const res = await chrome.tabs.sendMessage(tabId, { type: 'COLLECT_PAGE_JOBS' }).catch(() => null);
  if (!res?.ok || !Array.isArray(res.jobs)) {
    setMsg('未采集到岗位，请确认当前在 Boss直聘或智联招聘岗位列表/详情页。');
    return;
  }
  const push = await chrome.runtime.sendMessage({ type: 'PUSH_JOBS_TO_BRIDGE', jobs: res.jobs });
  setMsg(push.ok ? `已推送 ${res.jobs.length} 条岗位到本地候选池！` : String(push.error || '推送失败'));
});

document.getElementById('btnProbeResume')?.addEventListener('click', async () => {
  const tabId = await getActiveTabId();
  if (!tabId) return;
  const res = await chrome.tabs.sendMessage(tabId, { type: 'PROBE_RESUME' }).catch(() => null);
  if (!res?.ok || !res.rawText) {
    setMsg('当前页未能读取在线简历，建议直接在 Agent 对话中提供本地 PDF/Word 简历路径。');
    return;
  }
  const push = await chrome.runtime.sendMessage({
    type: 'PUSH_RESUME_TO_BRIDGE',
    platform: res.platform,
    rawText: res.rawText,
  });
  setMsg(push.ok ? '已将在线简历送入本地脱敏待命区，回 Agent 确认即可。' : String(push.error || '推送失败'));
});

void init();
