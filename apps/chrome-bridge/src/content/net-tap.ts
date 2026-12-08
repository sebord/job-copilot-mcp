/**
 * 运行在 MV3 MAIN 世界的只读网络响应监听器：
 * 绝不修改请求参数、绝不发起额外网络请求，仅在页面自身收到职位列表/详情/简历 JSON 时旁路投递给隔离世界 content-script。
 */
declare global {
  interface Window {
    __jobCopilotNetTapInstalled?: boolean;
  }
}

const TARGET_URL_PATTERNS = [
  'joblist.json',
  'search/job',
  'geek/job/detail',
  'zpgeek/resume',
  'geek/resume',
  'c/api/positions',
  'fe-api/c/api',
];

function shouldCaptureUrl(url: string): boolean {
  return TARGET_URL_PATTERNS.some((p) => url.includes(p));
}

function forwardJson(url: string, rawText: string) {
  try {
    const data = JSON.parse(rawText) as unknown;
    window.postMessage(
      {
        source: 'job-copilot-net-tap',
        url,
        data,
      },
      '*',
    );
  } catch {
    // 非 JSON 忽略
  }
}

if (!window.__jobCopilotNetTapInstalled) {
  window.__jobCopilotNetTapInstalled = true;

  const origFetch = window.fetch.bind(window);
  window.fetch = async (...args: Parameters<typeof fetch>) => {
    const res = await origFetch(...args);
    try {
      const reqUrl = typeof args[0] === 'string' ? args[0] : (args[0] as Request)?.url || res.url || '';
      if (reqUrl && shouldCaptureUrl(reqUrl)) {
        res
          .clone()
          .text()
          .then((txt) => forwardJson(reqUrl, txt))
          .catch(() => undefined);
      }
    } catch {
      // 旁路观察失败不影响页面主流程
    }
    return res;
  };

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  const xhrUrlMap = new WeakMap<XMLHttpRequest, string>();

  XMLHttpRequest.prototype.open = function (
    method: string,
    url: string | URL,
    asyncFlag?: boolean,
    username?: string | null,
    password?: string | null,
  ) {
    xhrUrlMap.set(this, String(url));
    return origOpen.call(this, method, url, asyncFlag ?? true, username, password);
  };

  XMLHttpRequest.prototype.send = function (...sendArgs: Parameters<XMLHttpRequest['send']>) {
    this.addEventListener('load', () => {
      const url = xhrUrlMap.get(this) || '';
      if (url && shouldCaptureUrl(url) && typeof this.responseText === 'string') {
        forwardJson(url, this.responseText);
      }
    });
    return origSend.apply(this, sendArgs);
  };
}

export {};
