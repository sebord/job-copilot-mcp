import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalStore } from '../packages/core/dist/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, '..');
const mcpEntry = resolve(rootDir, 'apps', 'mcp-server', 'dist', 'index.js');
const extDistDir = resolve(rootDir, 'apps', 'chrome-bridge', 'dist');
const outPath = resolve(rootDir, 'adapters', 'agent-skill', 'configs', 'generated-local-mcp.json');

const store = new LocalStore();
await store.getOrCreateBridgeToken();

const config = {
  mcpServers: {
    'job-copilot': {
      command: process.execPath,
      args: [mcpEntry],
      env: {
        JOB_COPILOT_BRIDGE_PORT: '17890',
      },
    },
  },
};

await mkdir(dirname(outPath), { recursive: true });
await writeFile(outPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');

console.log('=== Job Copilot MCP 跨平台本地配置已生成 ===');
console.log('操作系统:', process.platform);
console.log('Node 路径:', process.execPath);
console.log('配置文件:', outPath);
console.log('浏览器扩展加载目录:', extDistDir);
console.log('本地配对码文件:', store.tokenPath);
console.log('');
if (process.platform === 'win32') {
  console.log('Windows PowerShell 一键复制配对码:');
  console.log('  Get-Content "$env:USERPROFILE\\.job-copilot\\bridge-token" | Set-Clipboard');
} else {
  console.log('macOS 一键复制配对码:');
  console.log('  pbcopy < ~/.job-copilot/bridge-token');
}
