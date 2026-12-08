import { defaultRegistry, findAdapterByPlatform } from '../adapters/registry.js';

declare const chrome: {
  storage: {
    local: {
      get: (keys: string[]) => Promise<Record<string, unknown>>;
      set: (items: Record<string, unknown>) => Promise<void>;
    };
  };
  alarms: {
    create: (name: string, info: { periodInMinutes: number }) => void;
    onAlarm: { addListener: (cb: (alarm: { name: string }) => void) => void };
  };
  scripting: {
    executeScript: (opts: {
      target: { tabId: number };
      files: string[];
      world?: 'ISOLATED' | 'MAIN';
    }) => Promise<unknown>;
  };
  tabs: {
    query: (q: { url?: string | string[] }) => Promise<Array<{ id?: number; url?: string }>>;
    create: (opts: { url: string; active?: boolean }) => Promise<{ id?: number }>;
    update: (tabId: number, opts: { active?: boolean }) => Promise<unknown>;
    sendMessage: (tabId: number, msg: unknown) => Promise<Record<string, unknown>>;
    onUpdated: {
      addListener: (cb: (tabId: number, info: { status?: string }) => void) => void;
      removeListener: (cb: (tabId: number, info: { status?: string }) => void) => void;
    };
  };
  runtime: {
    onInstalled: { addListener: (cb: () => void) => void };
    onStartup: { addListener: (cb: () => void) => void };
    onMessage: {
      addListener: (
        cb: (
          req: { type: string; [key: string]: unknown },
          sender: unknown,
          sendResponse: (res: unknown) => void,
        ) => boolean | void,
      ) => void;
    };
  };
};

let ws: WebSocket | null = null;
let connected = false;
let connectingPromise: Promise<boolean> | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function startHeartbeat(socket: WebSocket) {
  stopHeartbeat();
  // Chrome 116+ 规定：MV3 Service Worker 只要每 <30s 有 WS 帧收发就不会进入空闲休眠
  heartbeatTimer = setInterval(() => {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'PING', ts: Date.now() }));
    }
  }, 20000);
}

function scheduleReconnect(delayMs = 5000) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectBridge();
  }, delayMs);
}

async function waitForTabReady(tabId: number, extraRenderMs = 2500): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    }, 12000);

    function onUpdated(updatedId: number, info: { status?: string }) {
      if (updatedId === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
  await new Promise((r) => setTimeout(r, extraRenderMs));
}

async function ensurePlatformTab(urlPrefix: string, targetUrl: string): Promise<number> {
  const existing = await chrome.tabs.query({ url: urlPrefix });
  const hit = existing.find((t) => typeof t.id === 'number');
  if (hit?.id) {
    return hit.id;
  }
  const created = await chrome.tabs.create({ url: targetUrl, active: false });
  if (!created.id) {
    throw new Error('无法创建浏览器标签页');
  }
  await waitForTabReady(created.id, 2500);
  return created.id;
}

async function sendMessageWithAutoInject(
  tabId: number,
  msg: unknown,
): Promise<Record<string, unknown> | null> {
  const firstTry = await chrome.tabs.sendMessage(tabId, msg).catch(() => null);
  if (firstTry) return firstTry;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['net-tap.js'],
      world: 'MAIN',
    });
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js'],
    });
    await new Promise((r) => setTimeout(r, 400));
    return await chrome.tabs.sendMessage(tabId, msg).catch(() => null);
  } catch {
    return null;
  }
}

async function handleServerRpc(
  socket: WebSocket,
  type: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
  const sendRpcResult = (ok: boolean, data?: unknown, error?: string) => {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(
        JSON.stringify({
          type: 'RPC_RESULT',
          payload: { requestId, ok, data, error },
        }),
      );
    }
  };

  try {
    const platform = typeof payload.platform === 'string' ? payload.platform : 'boss';
    const adapter = findAdapterByPlatform(platform);
    if (!adapter) {
      sendRpcResult(false, undefined, `不支持的平台: ${platform}`);
      return;
    }

    if (type === 'RPC_FETCH_RESUME') {
      const urlPattern =
        platform === 'boss' ? '*://*.zhipin.com/web/geek/resume*' : '*://*.zhaopin.com/*resume*';
      const tabId = await ensurePlatformTab(urlPattern, adapter.getResumePageUrl());
      let res = await sendMessageWithAutoInject(tabId, { type: 'PROBE_RESUME' });
      if (res && !res.ok && !res.blockedReason) {
        await new Promise((r) => setTimeout(r, 2000));
        res = await sendMessageWithAutoInject(tabId, { type: 'PROBE_RESUME' });
      }
      if (!res) {
        sendRpcResult(true, {
          ok: false,
          platform,
          error: '未能与简历页通信（可能标签页受限或尚未就绪）。',
        });
        return;
      }
      sendRpcResult(true, res);
      return;
    }

    if (type === 'RPC_COLLECT_JOBS') {
      const urlPattern =
        platform === 'boss' ? '*://*.zhipin.com/*' : '*://*.zhaopin.com/*';
      const city = typeof payload.city === 'string' ? payload.city : undefined;
      const keyword = typeof payload.keyword === 'string' ? payload.keyword : undefined;
      const searchUrl = adapter.buildSearchUrl(city, keyword);

      const existing = await chrome.tabs.query({ url: urlPattern });
      const searchTab = existing.find((t) =>
        t.url?.includes(platform === 'boss' ? '/web/geek/jobs' : 'sou.zhaopin.com') ||
        (platform === 'boss' && t.url?.includes('/web/geek/job')),
      );

      let tabId: number;
      if (searchTab?.id && !city && !keyword) {
        tabId = searchTab.id;
      } else if (payload.openIfMissing === false && !existing[0]?.id) {
        sendRpcResult(true, { ok: false, platform, error: '当前未打开该平台页面' });
        return;
      } else if (existing[0]?.id && !city && !keyword) {
        tabId = existing[0].id;
      } else {
        const created = await chrome.tabs.create({ url: searchUrl, active: false });
        if (!created.id) throw new Error('无法打开搜索标签页');
        await waitForTabReady(created.id, 3000);
        tabId = created.id;
      }

      let res: Record<string, unknown> | null = null;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        res = await sendMessageWithAutoInject(tabId, { type: 'COLLECT_PAGE_JOBS' });
        if (!res) break;
        if (res.blockedReason) break;
        const jobs = Array.isArray(res.jobs) ? res.jobs : [];
        if (jobs.length > 0) break;
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
      if (!res) {
        sendRpcResult(true, {
          ok: false,
          platform,
          error: '搜索页尚未就绪，请检查是否已登录或刷新页面。',
        });
        return;
      }
      sendRpcResult(true, res);
      return;
    }
  } catch (err) {
    sendRpcResult(false, undefined, err instanceof Error ? err.message : String(err));
  }
}

async function connectBridge(): Promise<boolean> {
  if (ws && ws.readyState === WebSocket.OPEN) return true;
  if (connectingPromise) return connectingPromise;

  connectingPromise = (async () => {
    const cfg = await chrome.storage.local.get(['bridgePort', 'bridgeToken']);
    const port = Number(cfg.bridgePort || 17890);
    const token = typeof cfg.bridgeToken === 'string' ? cfg.bridgeToken.trim() : '';
    if (!token) {
      connected = false;
      return false;
    }

    if (ws) {
      ws.close();
      ws = null;
    }

    return new Promise<boolean>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}?token=${encodeURIComponent(token)}`);
      let settled = false;

      socket.onopen = () => {
        ws = socket;
        connected = true;
        startHeartbeat(socket);
        socket.send(
          JSON.stringify({
            type: 'HELLO',
            payload: { platforms: defaultRegistry.listSupported().map((p) => p.platform) },
          }),
        );
        if (!settled) {
          settled = true;
          resolve(true);
        }
      };

      socket.onerror = () => {
        connected = false;
        stopHeartbeat();
        if (!settled) {
          settled = true;
          resolve(false);
        }
      };

      socket.onclose = () => {
        connected = false;
        stopHeartbeat();
        if (ws === socket) ws = null;
        scheduleReconnect(5000);
        if (!settled) {
          settled = true;
          resolve(false);
        }
      };

      socket.onmessage = async (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as {
            type?: string;
            payload?: Record<string, unknown>;
          };
          if (msg.type === 'PONG' || msg.type === 'HELLO_ACK') {
            return;
          }
          if (msg.type === 'RPC_FETCH_RESUME' || msg.type === 'RPC_COLLECT_JOBS') {
            await handleServerRpc(socket, msg.type, msg.payload || {});
            return;
          }
          if (
            msg.type === 'PREPARE_DRAFT' &&
            Array.isArray(msg.payload?.drafts)
          ) {
            const drafts = msg.payload.drafts as Array<{ sourceUrl: string; icebreaker: string }>;
            for (const draft of drafts) {
              const tab = await chrome.tabs.create({ url: draft.sourceUrl, active: true });
              if (tab.id) {
                setTimeout(() => {
                  void chrome.tabs.sendMessage(tab.id!, {
                    type: 'FILL_DRAFT',
                    icebreaker: draft.icebreaker,
                  });
                }, 1800);
              }
            }
          }
        } catch {
          // 忽略无效消息
        }
      };
    });
  })().finally(() => {
    connectingPromise = null;
  });

  return connectingPromise;
}

function ensureKeepaliveAlarm() {
  chrome.alarms.create('job-copilot-keepalive', { periodInMinutes: 1 });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'job-copilot-keepalive') {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      void connectBridge();
    } else {
      ws.send(JSON.stringify({ type: 'PING', ts: Date.now() }));
    }
  }
});

chrome.runtime.onInstalled.addListener(() => {
  ensureKeepaliveAlarm();
  void connectBridge();
});

chrome.runtime.onStartup.addListener(() => {
  ensureKeepaliveAlarm();
  void connectBridge();
});

ensureKeepaliveAlarm();
void connectBridge();

chrome.runtime.onMessage.addListener((req, _sender, sendResponse) => {
  if (req.type === 'GET_STATUS') {
    void connectBridge().then((ok) => sendResponse({ connected: ok }));
    return true;
  }
  if (req.type === 'RECONNECT') {
    void connectBridge().then((ok) => sendResponse({ connected: ok }));
    return true;
  }
  if (req.type === 'PUSH_JOBS_TO_BRIDGE') {
    void connectBridge().then((ok) => {
      if (!ok || !ws) {
        sendResponse({ ok: false, error: '未连接本地 MCP Bridge，请检查端口与 bridge-token' });
        return;
      }
      ws.send(JSON.stringify({ type: 'PUSH_JOBS', payload: { jobs: req.jobs } }));
      sendResponse({ ok: true });
    });
    return true;
  }
  if (req.type === 'PUSH_RESUME_TO_BRIDGE') {
    void connectBridge().then((ok) => {
      if (!ok || !ws) {
        sendResponse({ ok: false, error: '未连接本地 MCP Bridge' });
        return;
      }
      ws.send(
        JSON.stringify({
          type: 'PUSH_RESUME',
          payload: { platform: req.platform, rawText: req.rawText },
        }),
      );
      sendResponse({ ok: true });
    });
    return true;
  }
  return false;
});
