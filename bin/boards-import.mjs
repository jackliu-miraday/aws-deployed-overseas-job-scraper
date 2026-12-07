#!/usr/bin/env node
/**
 * 从第三方 ATS 目录导入 board 种子（LastRound AI，CC BY 4.0）。
 *
 *   npm run boards:import                 # 默认抽样 500，其中 100 个 active
 *   npm run boards:import -- --total=500 --active=100
 *   npm run boards:import -- --csv=./data/imports/xxx.csv
 *   npm run boards:import -- --dry-run
 *
 * 数据只覆盖 Greenhouse / Lever / Ashby；其余 ATS 后续再补。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataPaths, loadBoards, saveBoards } from '../src/store.mjs';
import {
  DIRECTORY,
  loadDirectory,
  sampleDirectory,
  rowsToBoards,
  mergeBoards,
} from '../src/ats/directory.mjs';
import { parseArgs, num } from '../src/args.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { flags } = parseArgs();

const total = num(flags.total, 500);
const active = num(flags.active, 100);
const seed = num(flags.seed, 42);
const dryRun = Boolean(flags['dry-run']);
const csvPath = flags.csv ? path.resolve(String(flags.csv)) : null;

const cacheFile = path.join(dataPaths(root).data, 'imports', DIRECTORY.file);

console.log(`目录: ${DIRECTORY.dir}`);
console.log(`许可: ${DIRECTORY.license}（需署名 LastRound AI）`);

let rows;
try {
  rows = await loadDirectory({ csvPath, cacheFile });
} catch (e) {
  console.error(`读取目录失败: ${e.message}`);
  console.error('可以手动下载 CSV 后用 --csv=<路径> 导入。');
  process.exit(1);
}

console.log(`目录总数: ${rows.length}`);

const sampled = sampleDirectory(rows, { total, active, seed });
const incoming = rowsToBoards(sampled);
const existing = loadBoards(root);
const merged = mergeBoards(existing, incoming);

const countBy = (list, fn) => {
  const m = new Map();
  for (const x of list) m.set(fn(x), (m.get(fn(x)) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};

console.log('');
console.log(`抽样: ${sampled.length}（active ${sampled.filter((r) => r.status === 'active').length} / paused ${sampled.filter((r) => r.status === 'paused').length}）`);
for (const [vendor, n] of countBy(sampled, (r) => r.ats_vendor)) {
  const a = sampled.filter((r) => r.ats_vendor === vendor && r.status === 'active').length;
  console.log(`  ${vendor.padEnd(12)} ${String(n).padStart(4)} 条，其中 active ${a}`);
}

console.log('');
console.log(`合并: 新增 ${merged.added.length}，已存在跳过 ${merged.skipped.length}，总计 ${merged.boards.length}`);

if (dryRun) {
  console.log('（--dry-run：未写入）');
} else {
  saveBoards(root, merged.boards);
  console.log(`已写入 ${path.relative(root, dataPaths(root).boards)}`);
  console.log('下一步: npm run monitor -- --limit=10   # 先小批量验证');
}