#!/usr/bin/env node
/**
 * 手工登记一个 ATS board（不经过 LinkedIn）。
 *
 *   npm run boards:add -- https://job-boards.greenhouse.io/vercel
 *   npm run boards:add -- https://jobs.ashbyhq.com/ramp --company=Ramp
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBoard } from '../src/ats/classify.mjs';
import { upsertBoard } from '../src/store.mjs';
import { fetchBoardJobs } from '../src/ats/providers.mjs';
import { parseArgs } from '../src/args.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { flags, positional } = parseArgs();
const url = flags.url || positional[0];

if (!url) {
  console.error('用法: npm run boards:add -- <ATS 职位/看板链接> [--company=名称]');
  process.exit(1);
}

const parsed = parseBoard(url);
if (!parsed) {
  console.error(`识别不了这个链接（可能不是 ATS）: ${url}`);
  process.exit(1);
}

const { board, created } = upsertBoard(root, {
  ...parsed,
  company: flags.company || null,
  source: 'manual',
  sourceUrl: url,
});

console.log(`${created ? '已新增' : '已更新'} board: ${board.key}（${board.ats} / ${board.token}）`);

try {
  const jobs = await fetchBoardJobs(board);
  console.log(`当前在招: ${jobs.length} 个职位`);
  for (const j of jobs.slice(0, 5)) console.log(`  - ${j.title}${j.location ? ` · ${j.location}` : ''}`);
  if (jobs.length > 5) console.log(`  ... 其余 ${jobs.length - 5} 个`);
  if (!jobs.length) console.log('（0 个：可能 token 不对，或该 board 当前没有公开职位）');
} catch (e) {
  console.log(`拉取失败: ${e.message}`);
}