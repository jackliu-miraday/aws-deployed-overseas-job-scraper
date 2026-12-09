#!/usr/bin/env node
/**
 * 统一代码驱动调度入口（支持四渠道全并发挂机）：
 *   pnpm run pipeline:full                       # 四渠道同时并发挂机，跑完全部 4,941 家企业（每 3 分钟后台单线程刷新一次 Excel）
 *   pnpm run pipeline:full -- --target-total=2000 # 四渠道并发跑到指定累计家数（如 2,000 家）
 *   pnpm run pipeline:full -- --channels=jobstreet,indeed # 仅并发跑指定渠道
 *   node bin/pipeline.mjs --mode=daily           # 每日增量
 *   node bin/pipeline.mjs --mode=weekly          # 每周增量（含官网 ATS 探针）
 *   node bin/pipeline.mjs --mode=full --dry-run  # 仅打印将并发启动的通道命令
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs, num } from '../src/args.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { flags } = parseArgs();

const mode = String(flags.mode || 'daily');
const dryRun = Boolean(flags['dry-run']);
const concurrency = Math.max(1, num(flags.concurrency, mode === 'full' ? 3 : 1));
const flushEvery = Math.max(1, num(flags['flush-every'], 50));
const exportIntervalSec = Math.max(30, num(flags['export-interval'], 180));
const jsSites = String(flags.sites || 'MY,SG');
const linkedinMode = String(flags['linkedin-mode'] || 'proxy');
const linkedinQuota = num(flags['linkedin-quota'], mode === 'weekly' ? 40 : 20);
const probeQuota = num(flags['probe-quota'], 30);

const channelSet = new Set(
  String(flags.channels || 'ats,jobstreet,indeed,linkedin')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
);

const pythonBin = fs.existsSync(path.join(root, '.venv', 'bin', 'python'))
  ? path.join(root, '.venv', 'bin', 'python')
  : 'python3';

function runStepSync(label, cmd, args) {
  console.log(`\n>>> [${label}] ${cmd} ${args.join(' ')}`);
  if (dryRun) return true;
  try {
    execFileSync(cmd, args, { cwd: root, stdio: 'inherit' });
    return true;
  } catch (e) {
    console.error(`!!! [${label}] 异常退出 (exit=${e.status ?? 1})，断点已保留`);
    return false;
  }
}

const activeChildren = new Set();

function runStepAsync(tag, cmd, args) {
  console.log(`>>> [并发启动 ${tag}] ${cmd} ${args.join(' ')}`);
  if (dryRun) return Promise.resolve({ tag, code: 0 });

  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    activeChildren.add(child);

    const pipeLines = (stream, isErr = false) => {
      const rl = readline.createInterface({ input: stream });
      rl.on('line', (line) => {
        const out = `[${tag}] ${line}`;
        if (isErr) console.error(out);
        else console.log(out);
      });
    };
    pipeLines(child.stdout, false);
    pipeLines(child.stderr, true);

    child.on('exit', (code, signal) => {
      activeChildren.delete(child);
      if (code === 0) {
        console.log(`<<< [${tag}] 完成 (exit=0)`);
      } else {
        console.error(`<<< [${tag}] 结束 (code=${code}, signal=${signal})，已落盘进度不受影响`);
      }
      resolve({ tag, code: code ?? 1, signal });
    });
  });
}

function getProgress() {
  const master = JSON.parse(fs.readFileSync(path.join(root, 'data', 'companies', 'master.json'), 'utf8'));
  const routing = JSON.parse(fs.readFileSync(path.join(root, 'data', 'companies', 'routing.json'), 'utf8'));
  const comps = Object.values(routing.companies || {});
  return {
    total: master.companies.length,
    linkedin: comps.filter((r) => r.lastLinkedinAt).length,
    indeed: comps.filter((r) => r.lastIndeedAt).length,
    jobstreet: comps.filter((r) => r.lastJobstreetAt).length,
  };
}

function hasRegisteredBoards() {
  const boardsPath = path.join(root, 'data', 'boards.json');
  return fs.existsSync(boardsPath) && JSON.parse(fs.readFileSync(boardsPath, 'utf8')).boards?.length > 0;
}

console.log(`=== 海外招聘情报流水线 (mode=${mode}, 单渠道内并发=${concurrency}, dryRun=${dryRun}) ===`);

if (mode === 'full') {
  const prog = getProgress();
  const finalGoal = flags['target-total'] ? Math.min(prog.total, num(flags['target-total'], prog.total)) : prog.total;

  console.log(
    `[当前进度] 总企业=${prog.total} | LinkedIn=${prog.linkedin} | Indeed=${prog.indeed} | JobStreet=${prog.jobstreet} | 目标=${finalGoal}`,
  );
  console.log(
    `[策略] 四渠道同时并发直推 ${finalGoal} 家（routing.json / boards.json 带跨语言原子目录锁；子进程 --no-export，主控每 ${exportIntervalSec}s 单线程刷新一次 Excel）\n`,
  );

  let shuttingDown = false;
  const forwardStop = (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[主控] 收到 ${sig}，正在通知所有并发子进程安全保存断点...`);
    for (const ch of activeChildren) {
      try {
        ch.kill('SIGINT');
      } catch {}
    }
  };
  process.once('SIGINT', () => forwardStop('SIGINT'));
  process.once('SIGTERM', () => forwardStop('SIGTERM'));

  const tasks = [];

  if (channelSet.has('ats') && hasRegisteredBoards()) {
    tasks.push(runStepAsync('ATS', 'node', ['bin/monitor.mjs']));
  }

  if (channelSet.has('jobstreet')) {
    tasks.push(
      runStepAsync('JS', 'node', [
        'bin/poll-jobstreet.mjs',
        `--sites=${jsSites}`,
        '--pages=1',
        '--page-size=100',
        `--concurrency=${concurrency}`,
        `--flush-every=${flushEvery}`,
        '--no-export',
        `--target-total=${finalGoal}`,
      ]),
    );
  }

  if (channelSet.has('indeed')) {
    tasks.push(
      runStepAsync('INDEED', pythonBin, [
        'scripts/poll_indeed.py',
        `--concurrency=${concurrency}`,
        `--flush-every=${flushEvery}`,
        '--no-export',
        `--target-total=${finalGoal}`,
      ]),
    );
  }

  if (channelSet.has('linkedin')) {
    tasks.push(
      runStepAsync('LI', 'node', [
        'bin/poll-linkedin.mjs',
        `--mode=${linkedinMode}`,
        `--concurrency=${concurrency}`,
        `--flush-every=${flushEvery}`,
        '--no-export',
        `--target-total=${finalGoal}`,
      ]),
    );
  }

  // 后台定时单线程刷新 Excel（互不争抢 .xlsx.tmp）
  let exporting = false;
  let exportTimer = null;
  if (!dryRun && tasks.length > 0) {
    exportTimer = setInterval(async () => {
      if (exporting || shuttingDown) return;
      exporting = true;
      try {
        await runStepAsync('EXPORT', 'node', ['bin/export-leads.mjs']);
      } finally {
        exporting = false;
      }
    }, exportIntervalSec * 1000);
  }

  await Promise.all(tasks);
  if (exportTimer) clearInterval(exportTimer);

  if (!shuttingDown) {
    if (channelSet.has('ats') && hasRegisteredBoards()) {
      runStepSync('ATS 新增看板补拉', 'node', ['bin/monitor.mjs', '--missing']);
    }
    runStepSync('最终汇总导出交付 Excel', 'node', ['bin/export-leads.mjs']);
  } else if (!dryRun) {
    runStepSync('中断前汇总导出交付 Excel', 'node', ['bin/export-leads.mjs']);
  }

  const endProg = dryRun ? prog : getProgress();
  console.log(
    `\n=== 全量并发流水线结束 | LinkedIn=${endProg.linkedin}/${endProg.total} | Indeed=${endProg.indeed}/${endProg.total} | JobStreet=${endProg.jobstreet}/${endProg.total} ===`,
  );
} else {
  // daily / weekly 模式（同样并发跑三路 + ATS）
  runStepSync('1. 主表同步', 'python3', ['scripts/sync_master.py']);

  if (mode === 'weekly') {
    runStepSync('2. 官网 ATS 增量探针', 'node', ['bin/probe-master.mjs', '--tier=P1', `--limit=${probeQuota}`]);
  }

  const targetTotal = flags['target-total'] ? num(flags['target-total'], 0) : 0;
  const pollArgs = [
    'bin/poll-linkedin.mjs',
    `--mode=${linkedinMode}`,
    `--concurrency=${concurrency}`,
    `--flush-every=${flushEvery}`,
    '--no-export',
  ];
  if (targetTotal > 0) pollArgs.push(`--target-total=${targetTotal}`);
  else pollArgs.push('--tier=P1', `--limit=${linkedinQuota}`);

  const tasks = [];
  if (hasRegisteredBoards()) tasks.push(runStepAsync('ATS', 'node', ['bin/monitor.mjs']));
  tasks.push(runStepAsync('CN-ATS', 'node', ['bin/poll-cn-ats.mjs']));
  tasks.push(runStepAsync('LI', 'node', pollArgs));
  tasks.push(
    runStepAsync('INDEED', pythonBin, [
      'scripts/poll_indeed.py',
      `--concurrency=${concurrency}`,
      '--no-export',
      targetTotal > 0 ? `--target-total=${targetTotal}` : `--limit=${linkedinQuota}`,
    ]),
  );
  tasks.push(
    runStepAsync('JS', 'node', [
      'bin/poll-jobstreet.mjs',
      `--sites=${jsSites}`,
      '--pages=1',
      '--page-size=100',
      `--concurrency=${concurrency}`,
      '--no-export',
      targetTotal > 0 ? `--target-total=${targetTotal}` : `--limit=${linkedinQuota}`,
    ]),
  );

  await Promise.all(tasks);
  runStepSync('5. 导出交付 Excel', 'node', ['bin/export-leads.mjs']);
  console.log('\n=== 流水线执行完毕 ===');
}
