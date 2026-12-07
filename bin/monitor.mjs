#!/usr/bin/env node
/**
 * 开/关岗监控：拉每个 board 的真相源，和上次快照比对。
 *
 *   npm run monitor
 *   npm run monitor -- --board=greenhouse:vercel
 *   npm run monitor -- --json
 *   npm run monitor -- --dry-run          # 只看结果，不更新快照
 *
 * 首次运行只建基线（不把全部在招职位报成「新开」）。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBoards, loadSnapshot, dataPaths, writeJson, updateBoard } from '../src/store.mjs';
import { monitorBoard, summarize } from '../src/ats/monitor.mjs';
import { parseArgs, num } from '../src/args.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { flags } = parseArgs();

const only = flags.board ? String(flags.board) : null;
const force = Boolean(flags.force);
const dryRun = Boolean(flags['dry-run']);
const asJson = Boolean(flags.json);
const delay = num(flags.delay, 600);

let boards = loadBoards(root);
if (only) boards = boards.filter((b) => b.key === only || b.key.includes(only));

const paused = boards.filter((b) => b.status === 'paused');
if (!flags.all) boards = boards.filter((b) => b.status !== 'paused');
if (paused.length && !flags.all) console.log(`暂停中（跳过 ${paused.length} 个，--all 可包含）`);

if (flags.missing) boards = boards.filter((b) => !loadSnapshot(root, b.key));
if (flags.limit) boards = boards.slice(0, num(flags.limit, 10));

// 上次被限流/封禁的 board 先冷却，避免反复撞墙
const nowMs = Date.now();
const cooling = boards.filter(
  (b) => !force && b.nextRetryAt && Date.parse(b.nextRetryAt) > nowMs,
);
if (cooling.length) {
  boards = boards.filter((b) => !cooling.includes(b));
  console.log(`冷却中（跳过 ${cooling.length} 个，--force 可强制）:`);
  for (const b of cooling) console.log(`  ${b.key} → ${b.nextRetryAt}`);
}
if (!boards.length) {
  if (cooling.length) {
    console.log(`全部 ${cooling.length} 个 board 都在冷却中，本次跳过。`);
    process.exit(0);
  }
  console.error(
    only
      ? `没有匹配的 board: ${only}`
      : '还没有 board。先跑 npm run scrape -- --register，或 npm run boards:add -- <ATS 链接>',
  );
  process.exit(1);
}

const startedAt = new Date();
const results = [];
const patches = [];
const concurrency = Math.max(1, num(flags.concurrency, 3));

async function runOne(board) {
  try {
    const r = await monitorBoard(root, board, { save: !dryRun });
    const tag = r.firstRun ? '基线' : `+${r.opened.length}/-${r.closed.length}`;
    console.log(`· ${board.key} ... ok  ${r.total} 个在招 (${tag})`);
    return {
      result: r,
      patch: { lastOkAt: new Date().toISOString(), lastError: null, nextRetryAt: null },
    };
  } catch (e) {
    const limited = e.status === 429;
    const tooBig = e.status === 413;
    const msg = limited
      ? '被限流（429），本次跳过'
      : tooBig
        ? '响应过大，已自动暂停'
        : e.status === 404
          ? 'board 已失效（404），自动暂停'
          : String(e.message || e);
    console.log(`· ${board.key} ... 失败: ${msg}`);
    return {
      result: {
        boardKey: board.key,
        ats: board.ats,
        company: board.company,
        ok: false,
        error: msg,
        rateLimited: limited,
      },
      patch: {
        lastError: msg,
        lastErrorAt: new Date().toISOString(),
        nextRetryAt: limited ? new Date(nowMs + 6 * 3600e3).toISOString() : null,
        ...(tooBig || e.status === 404 ? { status: 'paused' } : {}),
      },
    };
  }
}

let cursor = 0;
async function worker() {
  while (cursor < boards.length) {
    const board = boards[cursor++];
    const { result, patch } = await runOne(board);
    results.push(result);
    patches.push([board.key, patch]);
    if (delay) await new Promise((r) => setTimeout(r, delay + Math.random() * 300));
  }
}

await Promise.all(Array.from({ length: Math.min(concurrency, boards.length) }, () => worker()));

if (!dryRun) for (const [key, patch] of patches) updateBoard(root, key, patch);

const summary = summarize(results);
const latest = {
  runAt: startedAt.toISOString(),
  dryRun,
  summary,
  boards: results.map((r) => ({
    boardKey: r.boardKey,
    company: r.company,
    ats: r.ats,
    ok: r.ok,
    error: r.error || null,
    firstRun: r.firstRun ?? null,
    total: r.total ?? null,
    opened: r.opened?.map((j) => ({ id: j.id, title: j.title, url: j.url })) ?? [],
    closed: r.closed?.map((j) => ({ id: j.id, title: j.title, url: j.url })) ?? [],
    changed: r.changed?.map((j) => ({ id: j.id, title: j.title, url: j.url })) ?? [],
  })),
};

if (!dryRun) writeJson(dataPaths(root).latest, latest);

if (asJson) {
  console.log(JSON.stringify(latest, null, 2));
} else {
  console.log('');
  for (const r of results) {
    if (!r.ok || (!r.opened?.length && !r.closed?.length && !r.changed?.length)) continue;
    console.log(`## ${r.boardKey}${r.company ? `（${r.company}）` : ''}`);
    for (const j of r.opened) console.log(`  + 新开  ${j.title}${j.location ? ` · ${j.location}` : ''}`);
    for (const j of r.closed) console.log(`  - 关闭  ${j.title}${j.location ? ` · ${j.location}` : ''}`);
    for (const j of r.changed) console.log(`  ~ 变更  ${j.title}`);
    console.log('');
  }
  console.log(
    `汇总：${summary.boards} 个 board，成功 ${summary.ok}，失败 ${summary.failed}，` +
      `新开 ${summary.opened}，关闭 ${summary.closed}，变更 ${summary.changed}`,
  );
  if (dryRun) console.log('（--dry-run：未写入快照）');
  else console.log(`明细: ${path.relative(root, dataPaths(root).latest)}`);
}

if (summary.ok === 0 && summary.failed > 0) process.exit(1);