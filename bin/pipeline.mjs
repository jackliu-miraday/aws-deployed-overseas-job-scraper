#!/usr/bin/env node
/**
 * 统一代码驱动定时调度入口：
 *   node bin/pipeline.mjs --mode=daily    # 每日：同步主表 + 零风控 ATS 监控 + 小配额 LinkedIn 滚动轮询 + 导出交付 CSV
 *   node bin/pipeline.mjs --mode=weekly   # 每周：在 daily 基础上增加未探测高优企业官网 ATS 探针
 *   node bin/pipeline.mjs --dry-run       # 仅打印将执行的步骤
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, num } from '../src/args.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { flags } = parseArgs();

const mode = String(flags.mode || 'daily');
const dryRun = Boolean(flags['dry-run']);
const linkedinQuota = num(flags['linkedin-quota'], mode === 'weekly' ? 40 : 20);
const targetTotal = flags['target-total'] ? num(flags['target-total'], 0) : 0;
const concurrency = Math.max(1, num(flags.concurrency, 1));
const flushEvery = Math.max(1, num(flags['flush-every'], 50));
const probeQuota = num(flags['probe-quota'], 30);

const logDir = path.join(root, 'data', 'logs');
fs.mkdirSync(logDir, { recursive: true });

function runStep(label, cmd, args) {
  console.log(`\n>>> [${label}] ${cmd} ${args.join(' ')}`);
  if (dryRun) return;
  try {
    execFileSync(cmd, args, { cwd: root, stdio: 'inherit' });
  } catch (e) {
    console.error(`!!! [${label}] 失败 (exit=${e.status ?? 1})，继续执行后续步骤以免阻塞导出`);
  }
}

console.log(`=== Kerui 海外招聘情报流水线 (mode=${mode}, dryRun=${dryRun}) ===`);

// 1. 同步主表 Excel -> master.json & routing.json
runStep('1. 主表同步', 'python3', ['scripts/sync_master.py']);

// 2. 周度：增量探测尚未探测的高优企业官网（跳过已绑定 ATS 及 60 天冷却期内企业）
if (mode === 'weekly') {
  runStep('2. 官网 ATS 增量探针', 'node', ['bin/probe-master.mjs', '--tier=P1', `--limit=${probeQuota}`]);
}

// 3. 每日：零风控公开 ATS 看板快照监控（若 boards.json 非空）
const boardsPath = path.join(root, 'data', 'boards.json');
const hasBoards = fs.existsSync(boardsPath) && JSON.parse(fs.readFileSync(boardsPath, 'utf8')).boards?.length > 0;
if (hasBoards) {
  runStep('3a. ATS 公开接口监控', 'node', ['bin/monitor.mjs']);
} else {
  console.log('\n>>> [3a. ATS 公开接口监控] 暂无已注册可监控 ATS board，跳过');
}

// 3b. 国产 ATS（飞书/Moka）增量采集
runStep('3b. 国产 ATS 采集', 'node', ['bin/poll-cn-ats.mjs']);

// 4. 按优先级切片滚动轮询 LinkedIn（受配额与 7 天冷却保护）
const pollArgs = ['bin/poll-linkedin.mjs', '--tier=P1', `--concurrency=${concurrency}`, `--flush-every=${flushEvery}`];
if (targetTotal > 0) {
  pollArgs.push(`--target-total=${targetTotal}`);
} else {
  pollArgs.push(`--limit=${linkedinQuota}`);
}
runStep('4. LinkedIn 切片轮询', 'node', pollArgs);

// 5. 统一经过 Step 3 地域解析器过滤分级并导出最新交付 CSV
runStep('5. 导出交付 CSV', 'node', ['bin/export-leads.mjs']);

console.log('\n=== 流水线执行完毕 ===');
