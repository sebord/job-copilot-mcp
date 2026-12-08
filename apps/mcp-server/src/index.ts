#!/usr/bin/env node
import { LocalStore } from '@job-copilot/core';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { LocalWsBridge } from './bridge/ws-bridge.js';
import { createJobCopilotMcpServer } from './server.js';

async function main(): Promise<void> {
  const store = new LocalStore();
  const bridge = new LocalWsBridge(store);

  try {
    const port = await bridge.start();
    process.stderr.write(`[job-copilot-mcp] Local WS Bridge listening on ws://127.0.0.1:${port}\n`);
  } catch (err) {
    process.stderr.write(
      `[job-copilot-mcp] WS Bridge failed to bind (continuing stdio-only): ${
        err instanceof Error ? err.message : String(err)
      }\n`,
    );
  }

  const server = createJobCopilotMcpServer({ store, bridge });
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const shutdown = async () => {
    await bridge.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
  // 防止 Windows 宿主直接关闭 Stdio 管道时残留僵尸 node.exe 占用 17890 端口
  process.stdin.once('end', () => void shutdown());
  process.stdin.once('close', () => void shutdown());
}

main().catch((err) => {
  process.stderr.write(`[job-copilot-mcp] Fatal error: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
