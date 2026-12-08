import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { WebSocket } from 'ws';
import {
  exportJobAnalysisJsonSchema,
  LocalStore,
  makeJobDedupKey,
  parseResumeFile,
  rankTopJobs,
  sanitizeResumeText,
} from '../packages/core/dist/index.js';
import { LocalWsBridge } from '../apps/mcp-server/dist/bridge/ws-bridge.js';

const rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)));

function makeSampleAnalysis(idx, platform) {
  const score = 60 + ((idx * 7) % 39);
  return {
    job_id: `${platform}:job_${idx}`,
    platform,
    company_name: `${platform === 'boss' ? '星云' : '启航'}科技_${idx}`,
    job_title: `全栈/Agent 研发工程师_${idx}`,
    match_score: score,
    recommend_level: score >= 85 ? '强烈建议投' : score >= 70 ? '备选可投' : '谨慎避坑',
    one_liner: `【薪资福利】30-45K·15薪，六险一金｜【公司与业务】B轮AI SaaS，入职主导企业智能体编排｜【核心要求】TS/Node/Java与LLM网关经验｜【成长与匹配】匹配${score}分，带3人小组获管理与B端大客经验`,
    facts: {
      salary_and_benefits: '30-45K·15薪，补充商业险',
      core_requirements: ['3年以上后端/全栈经验', '熟悉 TypeScript 或 Java', '有大模型 Agent 落地经验'],
      city_match: true,
    },
    inferences: {
      company_background: 'B轮企业服务团队，营收聚焦中大型客户私有化交付',
      predicted_daily_business: '前6个月核心推进 AI 工作流引擎稳定化与客户交付定制',
      confidence: 'medium',
    },
    extra_growth: {
      summary: '可带3人研发小组，并直接参与头部客户方案评审积累B端商业思维',
      tags: ['管理经验', '商业思维', '客户资源'],
      evidence_from_jd: 'JD明确写明“带领3人小组对接KA客户技术方案落地”',
    },
    my_advantage: '主导过商业AI Agent平台从0到1架构与团队管理，高度匹配贵司Agent落地与带队要求',
    red_flags: [],
    verify_questions: ['这个岗位汇报线是谁，3人小组目前人员配齐了吗？', '入职后业绩考核更偏向客户交付验收还是产品通用能力？'],
    icebreaker: `您好，我主导过本地MCP与多端Agent网关落地，和贵司${platform === 'boss' ? '智能体编排' : '企业级交付'}岗位高度契合，期待交流！`,
  };
}

function makeRawJob(platform, externalJobId, city = '杭州') {
  return {
    platform,
    externalJobId,
    dedupKey: makeJobDedupKey(platform, externalJobId),
    companyName: platform === 'boss' ? '未来智算科技' : '华信企业服务',
    companyMeta: 'B轮 · 100-499人 · AI应用',
    jobTitle: '高级全栈 / AI Agent 工程师',
    city,
    district: '余杭区',
    salaryRaw: '30-45K·15薪',
    hrActive: '今日活跃',
    jdText: '负责企业级 AI Agent 与 MCP 插件网关架构，带领3人小组对接 KA 大客户落地，五险一金与年度体检。',
    sourceUrl:
      platform === 'boss'
        ? `https://www.zhipin.com/job_detail/${externalJobId}.html`
        : `https://jobs.zhaopin.com/${externalJobId}.htm`,
    externalCompanyBrief: '',
    collectedAt: new Date().toISOString(),
  };
}

async function runR1(tempHome) {
  await mkdir(tempHome, { recursive: true });
  const resumeFile = join(tempHome, 'raw-resume.txt');
  const rawContent = [
    '姓名：张三丰',
    '手机：13812345678',
    '邮箱：zhangsanfeng@example.com',
    '身份证：330106199505121234',
    '微信号：wxid_secret_9988',
    '技能：Java / Spring Boot / TypeScript / Node.js / MCP / AI Agent 研发经验 6 年。',
  ].join('\n');
  await writeFile(resumeFile, rawContent, 'utf8');

  const parsedText = await parseResumeFile(resumeFile);
  const sanitized = sanitizeResumeText(parsedText, { candidateName: '张三丰' });
  const store = new LocalStore(tempHome);
  await store.saveProfile({
    targetCities: ['杭州', '上海'],
    expectedSalary: '30k-45k',
    growthPriorities: ['管理经验', '商业思维', '客户资源'],
    preferredPlatforms: ['boss', 'zhaopin'],
    sanitizedResume: sanitized.sanitizedText,
    redactionSummary: sanitized.redactions,
    resumeSource: 'local_file',
    updatedAt: new Date().toISOString(),
  });

  const diskProfile = JSON.parse(await readFile(store.profilePath, 'utf8'));
  const text = diskProfile.sanitizedResume;
  for (const secret of ['13812345678', 'zhangsanfeng@example.com', '330106199505121234', 'wxid_secret_9988', '张三丰']) {
    assert.equal(text.includes(secret), false, `敏感信息未脱敏: ${secret}`);
  }
  assert.ok(sanitized.totalRedacted >= 4, `脱敏数量应 >= 4，实际 ${sanitized.totalRedacted}`);
  console.log('[R1 PASS] 简历解析与脱敏落盘通过，totalRedacted =', sanitized.totalRedacted);
}

async function runR2() {
  const schema = exportJobAnalysisJsonSchema();
  assert.ok(schema && typeof schema === 'object', 'JSON Schema 导出失败');

  const items = [];
  for (let i = 1; i <= 35; i += 1) {
    items.push(makeSampleAnalysis(i, i % 2 === 0 ? 'boss' : 'zhaopin'));
  }
  // 注入 1 条缺字段反例
  items.push({ job_id: 'boss:bad_sample', platform: 'boss', match_score: 99 });

  const res = rankTopJobs(items, 30);
  assert.equal(res.rejected.length, 1, '反例应被 Zod 拦截');
  assert.equal(res.ranked.length, 30, '合法结果应稳定截断为 30 条');
  for (let i = 1; i < res.ranked.length; i += 1) {
    assert.ok(res.ranked[i - 1].match_score >= res.ranked[i].match_score, '排榜未严格降序');
  }
  assert.ok(res.ranked.some((r) => r.platform === 'boss') && res.ranked.some((r) => r.platform === 'zhaopin'));
  console.log('[R2 PASS] 35+1反例验证通过，拦截 1 条，输出 Top 30 降序榜首分 =', res.ranked[0].match_score);
}

async function runR3() {
  const distDir = join(rootDir, 'apps/chrome-bridge/dist');
  for (const f of ['manifest.json', 'background.js', 'content.js', 'popup.js', 'popup.html', 'adapters-registry.js']) {
    assert.equal(existsSync(join(distDir, f)), true, `缺少扩展构建产物: ${f}`);
  }
  const registryMod = await import(pathToFileURL(join(distDir, 'adapters-registry.js')).href);
  const bossAdapter = registryMod.findAdapterByUrl('https://www.zhipin.com/web/geek/job?city=101210100');
  const zhaopinAdapter = registryMod.findAdapterByUrl('https://sou.zhaopin.com/?jl=653');
  const unknown = registryMod.findAdapterByUrl('https://example.com/');
  assert.equal(bossAdapter?.platform, 'boss');
  assert.equal(zhaopinAdapter?.platform, 'zhaopin');
  assert.equal(unknown, null);
  assert.notEqual(makeJobDedupKey('boss', '12345'), makeJobDedupKey('zhaopin', '12345'));
  console.log('[R3 PASS] MV3 产物齐全且 Boss/智联 SPI 路由与去重 Key 验证通过');
}

async function expectWsRejected(url, headers = {}) {
  await new Promise((resolvePromise, rejectPromise) => {
    const ws = new WebSocket(url, { headers });
    ws.once('open', () => {
      ws.close();
      rejectPromise(new Error(`预期拒绝连接但成功连上: ${url}`));
    });
    ws.once('unexpected-response', () => resolvePromise());
    ws.once('error', () => resolvePromise());
  });
}

async function runR4(tempHome) {
  const store = new LocalStore(tempHome);
  const bridge = new LocalWsBridge(store);
  const port = await bridge.start(0);
  const token = await store.getOrCreateBridgeToken();

  try {
    await expectWsRejected(`ws://127.0.0.1:${port}`);
    await expectWsRejected(`ws://127.0.0.1:${port}?token=${token}`, { Origin: 'https://evil.example' });

    const bossJob = makeRawJob('boss', 'b_1001');
    const zhaopinJob = makeRawJob('zhaopin', 'z_2002');

    await new Promise((resolvePromise, rejectPromise) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}?token=${token}`, {
        headers: { Origin: 'chrome-extension://test-extension-id' },
      });
      ws.once('error', rejectPromise);
      ws.once('open', () => {
        ws.send(JSON.stringify({ type: 'PUSH_JOBS', payload: { jobs: [bossJob, zhaopinJob] } }));
      });
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'ACK_JOBS') {
          assert.equal(msg.added, 2);
          ws.close();
          resolvePromise();
        }
      });
    });

    const jobsOnDisk = JSON.parse(await readFile(store.jobsPath, 'utf8'));
    assert.equal(jobsOnDisk.length, 2);
    assert.deepEqual(
      jobsOnDisk.map((j) => j.platform).sort(),
      ['boss', 'zhaopin'],
    );
    console.log('[R4 PASS] WS Bridge 鉴权/Origin 拦截及双平台 jobs.json 落盘验证通过');
  } finally {
    await bridge.close();
  }
}

async function runR5(tempHome) {
  const store = new LocalStore(tempHome);
  const token = await store.getOrCreateBridgeToken();
  const bridgePort = 18900 + Math.floor(Math.random() * 500);

  const transport = new StdioClientTransport({
    command: 'node',
    args: [join(rootDir, 'apps/mcp-server/dist/index.js')],
    env: {
      ...process.env,
      JOB_COPILOT_HOME: tempHome,
      JOB_COPILOT_BRIDGE_PORT: String(bridgePort),
      LLM_API_KEY: '',
      OPENAI_API_KEY: '',
    },
  });

  const client = new Client({ name: 'verify-e2e-client', version: '0.1.0' });
  await client.connect(transport);

  let wsClient;
  try {
    const statusRes = await client.callTool({ name: 'get_profile_status', arguments: {} });
    const statusJson = JSON.parse(statusRes.content[0].text);
    assert.equal(statusJson.configured, false);

    // 连接 MCP Server 拉起的本地 WS Bridge 并等待 PREPARE_DRAFT
    const receivedDraftsPromise = new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => rejectPromise(new Error('等待 PREPARE_DRAFT 超时')), 8000);
      wsClient = new WebSocket(`ws://127.0.0.1:${bridgePort}?token=${token}`);
      wsClient.once('error', rejectPromise);
      wsClient.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'PREPARE_DRAFT') {
          clearTimeout(timer);
          resolvePromise(msg.payload.drafts);
        }
      });
    });

    await client.callTool({
      name: 'setup_profile',
      arguments: {
        targetCities: ['杭州'],
        expectedSalary: '30k-45k',
        resumeRawText: '手机13900001111 邮箱 dev@test.cn 6年Java与TypeScript全栈经验，主导AI Agent网关。',
      },
    });

    await client.callTool({
      name: 'ingest_jobs',
      arguments: { jobs: [makeRawJob('boss', 'b_9001'), makeRawJob('zhaopin', 'z_9002')] },
    });

    const listRes = await client.callTool({ name: 'list_collected_jobs', arguments: { platform: 'all' } });
    const listJson = JSON.parse(listRes.content[0].text);
    assert.equal(listJson.totalInPool, 2);

    const analyzeRes = await client.callTool({ name: 'analyze_and_rank_jobs', arguments: { topN: 30 } });
    const analyzeJson = JSON.parse(analyzeRes.content[0].text);
    assert.equal(analyzeJson.mode, 'host_llm');
    assert.equal(analyzeJson.candidateJobs.length, 2);

    const a1 = makeSampleAnalysis(9001, 'boss');
    a1.job_id = 'boss:b_9001';
    a1.match_score = 94;
    const a2 = makeSampleAnalysis(9002, 'zhaopin');
    a2.job_id = 'zhaopin:z_9002';
    a2.match_score = 88;

    const saveRes = await client.callTool({
      name: 'save_host_analysis_and_rank',
      arguments: { results: [a2, a1], topN: 30 },
    });
    const saveJson = JSON.parse(saveRes.content[0].text);
    assert.equal(saveJson.savedCount, 2);
    assert.equal(saveJson.ranked[0].job_id, 'boss:b_9001');

    const draftRes = await client.callTool({
      name: 'prepare_apply_drafts',
      arguments: { jobIds: ['boss:b_9001', 'zhaopin:z_9002'] },
    });
    const draftJson = JSON.parse(draftRes.content[0].text);
    assert.equal(draftJson.mode, 'chrome_bridge_dispatched');
    assert.equal(draftJson.draftsCount, 2);

    const receivedDrafts = await receivedDraftsPromise;
    assert.equal(receivedDrafts.length, 2);
    assert.ok(receivedDrafts[0].icebreaker.length >= 10);
    console.log('[R5 PASS] Stdio MCP 全链路 + Host-LLM 排榜 + WS PREPARE_DRAFT 验证通过');
  } finally {
    if (wsClient) wsClient.close();
    await client.close();
  }
}

async function runR6() {
  const skillMd = await readFile(join(rootDir, 'adapters/agent-skill/SKILL.md'), 'utf8');
  assert.ok(skillMd.includes('setup_profile') && skillMd.includes('analyze_and_rank_jobs') && skillMd.includes('prepare_apply_drafts'));
  for (const name of ['cursor-mcp.json', 'claude-code-mcp.json', 'antigravity-mcp.json']) {
    const cfg = JSON.parse(await readFile(join(rootDir, 'adapters/agent-skill/configs', name), 'utf8'));
    const entry = cfg.mcpServers['job-copilot'];
    assert.ok(entry?.args?.[0]?.endsWith('apps/mcp-server/dist/index.js'), `配置路径不正确: ${name}`);
  }
  console.log('[R6 PASS] SKILL.md 与三份本地 Agent MCP 配置模板校验通过');
}

async function runR7(tempHome) {
  await mkdir(tempHome, { recursive: true });
  const manifest = JSON.parse(await readFile(join(rootDir, 'apps/chrome-bridge/dist/manifest.json'), 'utf8'));
  assert.ok(Array.isArray(manifest.permissions) && manifest.permissions.includes('alarms'), 'manifest 缺少 alarms 权限');

  const store = new LocalStore(tempHome);
  const token = await store.getOrCreateBridgeToken();
  const bridgePort = 19400 + Math.floor(Math.random() * 400);

  const transport = new StdioClientTransport({
    command: 'node',
    args: [join(rootDir, 'apps/mcp-server/dist/index.js')],
    env: {
      ...process.env,
      JOB_COPILOT_HOME: tempHome,
      JOB_COPILOT_BRIDGE_PORT: String(bridgePort),
    },
  });

  const client = new Client({ name: 'verify-r7-client', version: '0.1.0' });
  await client.connect(transport);

  let wsClient;
  try {
    // 触发 get_profile_status 确保桥就绪
    await client.callTool({ name: 'get_profile_status', arguments: {} });

    let pongReceived = false;
    wsClient = new WebSocket(`ws://127.0.0.1:${bridgePort}?token=${token}`);
    await new Promise((resolvePromise, rejectPromise) => {
      wsClient.once('error', rejectPromise);
      wsClient.once('open', () => {
        wsClient.send(JSON.stringify({ type: 'PING', ts: Date.now() }));
      });
      wsClient.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'PONG') {
          pongReceived = true;
          resolvePromise();
        } else if (msg.type === 'RPC_FETCH_RESUME') {
          wsClient.send(
            JSON.stringify({
              type: 'RPC_RESULT',
              payload: {
                requestId: msg.payload.requestId,
                ok: true,
                data: {
                  ok: true,
                  platform: 'boss',
                  rawText: '姓名：李四 手机13899998888 邮箱 lisi@test.com 7年全栈与AI Agent研发经验，主导多人团队交付。',
                },
              },
            }),
          );
        } else if (msg.type === 'RPC_COLLECT_JOBS') {
          wsClient.send(
            JSON.stringify({
              type: 'RPC_RESULT',
              payload: {
                requestId: msg.payload.requestId,
                ok: true,
                data: {
                  ok: true,
                  platform: 'boss',
                  jobs: [makeRawJob('boss', 'b_rpc_701', '成都')],
                },
              },
            }),
          );
        }
      });
    });

    assert.equal(pongReceived, true, '未收到心跳 PONG 响应');

    const resumeRpcRes = await client.callTool({
      name: 'fetch_resume_from_browser',
      arguments: {
        platform: 'boss',
        autoSaveCities: ['成都', '远程'],
        candidateName: '李四',
      },
    });
    const resumeJson = JSON.parse(resumeRpcRes.content[0].text);
    assert.equal(resumeJson.ok, true);
    assert.equal(resumeJson.autoSaved, true);

    const diskProfile = JSON.parse(await readFile(store.profilePath, 'utf8'));
    assert.equal(diskProfile.sanitizedResume.includes('13899998888'), false);
    assert.deepEqual(diskProfile.targetCities, ['成都', '远程']);

    const collectRpcRes = await client.callTool({
      name: 'collect_jobs_from_browser',
      arguments: { platform: 'boss', city: '成都' },
    });
    const collectJson = JSON.parse(collectRpcRes.content[0].text);
    assert.equal(collectJson.ok, true);
    assert.equal(collectJson.added, 1);

    const diskJobs = JSON.parse(await readFile(store.jobsPath, 'utf8'));
    assert.equal(diskJobs[0].dedupKey, 'boss:b_rpc_701');
    console.log('[R7 PASS] PING/PONG 心跳 + fetch_resume_from_browser + collect_jobs_from_browser 双向 RPC 全链路通过');
  } finally {
    if (wsClient) wsClient.close();
    await client.close();
  }
}

const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const target = onlyArg ? onlyArg.split('=')[1] : 'ALL';
const tempRoot = await mkdtemp(join(tmpdir(), 'job-copilot-e2e-'));

try {
  if (target === 'ALL' || target === 'R1') await runR1(join(tempRoot, 'r1'));
  if (target === 'ALL' || target === 'R2') await runR2();
  if (target === 'ALL' || target === 'R3') await runR3();
  if (target === 'ALL' || target === 'R4') await runR4(join(tempRoot, 'r4'));
  if (target === 'ALL' || target === 'R5') await runR5(join(tempRoot, 'r5'));
  if (target === 'ALL' || target === 'R6') await runR6();
  if (target === 'ALL' || target === 'R7') await runR7(join(tempRoot, 'r7'));
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
