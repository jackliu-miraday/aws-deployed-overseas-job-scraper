#!/usr/bin/env node
/**
 * 从已有 report.json 里提取 ATS 外链，登记成待监控 board。
 * （scrape 加 --register 会自动做同样的事）
 *
 *   npm run boards:sync
 *   npm run boards:sync -- --report=data/reports/report.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, loadBoards } from '../src/store.mjs';
import { syncBoardsFromJobs } from '../src/ats/boards.mjs';
import { parseArgs } from '../src/args.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { flags } = parseArgs();
const reportFile = flags.report
  ? path.resolve(flags.report)
  : path.join(root, 'data', 'reports', 'report.json');

if (!fs.existsSync(reportFile)) {
  console.error(`找不到报告: ${reportFile}\n先跑 npm run scrape`);
  process.exit(1);
}

const report = readJson(reportFile, null);
const jobs = report?.jobs || [];
const { created, updated, skipped } = syncBoardsFromJobs(root, jobs);
const boards = loadBoards(root);

console.log(`报告: ${path.relative(root, reportFile)}（${jobs.length} 条）`);
console.log(`新增 board: ${created.length}${created.length ? ` → ${created.join(', ')}` : ''}`);
console.log(`更新 board: ${updated.length}，跳过: ${skipped.length}（聚合站/不可监控）`);
console.log(`当前共 ${boards.length} 个 board：`);
for (const b of boards) {
  console.log(`  ${b.key.padEnd(40)} ${b.company || '-'}`);
}

const withUrl = jobs.filter((j) => j.applyUrl);
const unknown = withUrl.filter((j) => !j.boardKey || j.ats === 'html');
if (unknown.length) {
  console.log(`\n有外链但只能按 HTML 启发式监控（${unknown.length} 条）：`);
  for (const j of unknown.slice(0, 10)) console.log(`  ${j.applyUrl}`);
}