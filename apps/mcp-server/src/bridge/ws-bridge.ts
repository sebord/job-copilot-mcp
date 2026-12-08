import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import {
  NormalizedJobSchema,
  type LocalStore,
  type NormalizedJob,
  type PlatformId,
} from '@job-copilot/core';
import { WebSocket, WebSocketServer } from 'ws';

export interface DraftInstruction {
  jobId: string;
  platform: PlatformId;
  companyName: string;
  jobTitle: string;
  sourceUrl: string;
  icebreaker: string;
}

export interface BridgeStatus {
  listening: boolean;
  port: number;
  connectedClients: number;
  supportedPlatforms: string[];
  hasProbedResume: boolean;
  tokenPath: string;
}

function constantTimeMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function isAllowedOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return true; // 本地非浏览器客户端或 Node 测试客户端允许无 Origin
  return originHeader.startsWith('chrome-extension://') || originHeader.startsWith('moz-extension://');
}

export class LocalWsBridge {
  private readonly store: LocalStore;
  private httpServer: HttpServer | null = null;
  private wss: WebSocketServer | null = null;
  private clients = new Set<WebSocket>();
  private supportedPlatforms = new Set<string>(['boss', 'zhaopin']);
  private lastProbedResume: { rawText: string; platform: string; capturedAt: string } | null = null;
  private pendingRpc = new Map<
    string,
    { resolve: (val: unknown) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  private boundPort = 0;
  private expectedToken = '';

  constructor(store: LocalStore) {
    this.store = store;
  }

  async start(port = Number(process.env.JOB_COPILOT_BRIDGE_PORT ?? 17890)): Promise<number> {
    if (this.httpServer) return this.boundPort;
    this.expectedToken = await this.store.getOrCreateBridgeToken();

    const httpServer = createServer((_req, res) => {
      res.writeHead(426, { 'Content-Type': 'text/plain' });
      res.end('WebSocket upgrade required');
    });

    const wss = new WebSocketServer({ noServer: true });

    httpServer.on('upgrade', (req: IncomingMessage, socket, head) => {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      if (!isAllowedOrigin(origin)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const headerToken = typeof req.headers['x-bridge-token'] === 'string' ? req.headers['x-bridge-token'] : '';
      const queryToken = url.searchParams.get('token') || '';
      const token = headerToken || queryToken;

      if (!token || !constantTimeMatch(token, this.expectedToken)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    });

    wss.on('connection', (ws) => {
      this.clients.add(ws);
      ws.on('close', () => {
        this.clients.delete(ws);
      });
      ws.on('message', (data) => {
        void this.handleMessage(ws, data.toString());
      });
    });

    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(port, '127.0.0.1', () => {
        httpServer.removeListener('error', reject);
        resolve();
      });
    });

    const addr = httpServer.address();
    this.boundPort = typeof addr === 'object' && addr ? addr.port : port;
    this.httpServer = httpServer;
    this.wss = wss;
    return this.boundPort;
  }

  private async handleMessage(ws: WebSocket, raw: string): Promise<void> {
    let msg: { type?: string; payload?: Record<string, unknown> };
    try {
      msg = JSON.parse(raw) as { type?: string; payload?: Record<string, unknown> };
    } catch {
      ws.send(JSON.stringify({ type: 'ERROR', error: 'Invalid JSON payload' }));
      return;
    }

    if (msg.type === 'PING') {
      ws.send(JSON.stringify({ type: 'PONG', ts: Date.now() }));
      return;
    }

    if (msg.type === 'RPC_RESULT') {
      const requestId = typeof msg.payload?.requestId === 'string' ? msg.payload.requestId : '';
      const pending = this.pendingRpc.get(requestId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingRpc.delete(requestId);
        if (msg.payload?.ok) {
          pending.resolve(msg.payload.data);
        } else {
          pending.reject(new Error(String(msg.payload?.error || 'Chrome Bridge RPC 执行失败')));
        }
      }
      return;
    }

    if (msg.type === 'HELLO') {
      const platforms = msg.payload?.platforms;
      if (Array.isArray(platforms)) {
        platforms.forEach((p) => {
          if (typeof p === 'string') this.supportedPlatforms.add(p);
        });
      }
      ws.send(JSON.stringify({ type: 'HELLO_ACK', port: this.boundPort }));
      return;
    }

    if (msg.type === 'PUSH_JOBS') {
      const rawJobs = Array.isArray(msg.payload?.jobs) ? msg.payload?.jobs : [];
      const validJobs: NormalizedJob[] = [];
      for (const item of rawJobs) {
        const parsed = NormalizedJobSchema.safeParse(item);
        if (parsed.success) validJobs.push(parsed.data);
      }
      const stats = await this.store.upsertJobs(validJobs);
      ws.send(JSON.stringify({ type: 'ACK_JOBS', ...stats }));
      return;
    }

    if (msg.type === 'PUSH_RESUME') {
      const rawText = typeof msg.payload?.rawText === 'string' ? msg.payload.rawText.trim() : '';
      const platform = typeof msg.payload?.platform === 'string' ? msg.payload.platform : 'boss';
      if (rawText.length >= 10) {
        this.lastProbedResume = {
          rawText,
          platform,
          capturedAt: new Date().toISOString(),
        };
      }
      ws.send(
        JSON.stringify({
          type: 'ACK_RESUME',
          captured: Boolean(this.lastProbedResume),
        }),
      );
      return;
    }

    ws.send(JSON.stringify({ type: 'ERROR', error: `Unsupported message type: ${String(msg.type)}` }));
  }

  getStatus(): BridgeStatus {
    return {
      listening: Boolean(this.httpServer),
      port: this.boundPort,
      connectedClients: this.clients.size,
      supportedPlatforms: Array.from(this.supportedPlatforms),
      hasProbedResume: Boolean(this.lastProbedResume),
      tokenPath: this.store.tokenPath,
    };
  }

  getLastProbedResume(): { rawText: string; platform: string; capturedAt: string } | null {
    return this.lastProbedResume;
  }

  setLastProbedResume(rawText: string, platform: string): void {
    if (rawText.trim().length >= 10) {
      this.lastProbedResume = {
        rawText: rawText.trim(),
        platform,
        capturedAt: new Date().toISOString(),
      };
    }
  }

  async requestFromClient<T>(
    type: 'RPC_FETCH_RESUME' | 'RPC_COLLECT_JOBS',
    payload: Record<string, unknown>,
    timeoutMs = 20000,
  ): Promise<T> {
    const activeClient = Array.from(this.clients).find((c) => c.readyState === WebSocket.OPEN);
    if (!activeClient) {
      throw new Error('当前没有在线的 Chrome Bridge 客户端，请确认浏览器已打开且扩展已连接。');
    }
    const requestId = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(requestId);
        reject(new Error(`Chrome Bridge RPC (${type}) 响应超时（${timeoutMs}ms）`));
      }, timeoutMs);

      this.pendingRpc.set(requestId, {
        resolve: (val) => resolve(val as T),
        reject,
        timer,
      });

      activeClient.send(
        JSON.stringify({
          type,
          payload: {
            requestId,
            ...payload,
          },
        }),
      );
    });
  }

  /**
   * 仅下发人机协同草稿准备指令（打开页面并填充/复制招呼语），绝不自动发送。
   */
  sendPrepareDrafts(drafts: DraftInstruction[]): { deliveredToClients: number; draftsCount: number } {
    const packet = JSON.stringify({
      type: 'PREPARE_DRAFT',
      payload: { drafts },
    });
    let delivered = 0;
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(packet);
        delivered += 1;
      }
    }
    return { deliveredToClients: delivered, draftsCount: drafts.length };
  }

  async close(): Promise<void> {
    for (const pending of this.pendingRpc.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Bridge 已关闭'));
    }
    this.pendingRpc.clear();
    for (const client of this.clients) {
      client.close();
    }
    this.clients.clear();
    if (this.wss) {
      await new Promise<void>((resolve) => this.wss!.close(() => resolve()));
      this.wss = null;
    }
    if (this.httpServer) {
      await new Promise<void>((resolve) => this.httpServer!.close(() => resolve()));
      this.httpServer = null;
    }
    this.boundPort = 0;
  }
}
