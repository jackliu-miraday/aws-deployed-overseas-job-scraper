#!/usr/bin/env node
/**
 * 抓 LinkedIn 职位（接口版，不点卡片）。
 *
 *   npm run scrape
 *   KEYWORDS=出海 LOCATION=北京市 LIMIT=50 npm run scrape
 *   npm run scrape -- --keywords=出海 --limit=50 --register
 *   HEADLESS=0 npm run scrape          # 想看浏览器就打开
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runScrape } from '../src/linkedin/scrape.mjs';
import { parseArgs, num } from '../src/args.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { flags, positional } = parseArgs();

const keywords = flags.keywords || positional[0] || process.env.KEYWORDS || '出海';
const location = flags.location ?? process.env.LOCATION ?? '';
const limit = num(flags.limit ?? process.env.LIMIT, 25);
const concurrency = num(flags.concurrency ?? process.env.CONCURRENCY, 4);
const headless = !(flags.headless === '0' || process.env.HEADLESS === '0');
const register = Boolean(flags.register) || process.env.REGISTER === '1';
const outFile = flags.out ? path.resolve(String(flags.out)) : undefined;

console.log(`LinkedIn 接口抓取 · 关键词=${keywords}${location ? ` · 地点=${location}` : ''} · 上限=${limit}`);

try {
  const { report, outFile, boards, stats, detailFailures } = await runScrape({
    root,
    keywords,
    location,
    limit,
    concurrency,
    headless,
    register,
    outFile,
    onProgress: (m) => console.log(m),
  });

  console.log('');
  console.log(`完成：${stats.total} 条，用时 ${(report.elapsedMs / 1000).toFixed(1)}s`);
  console.log(`  站内 Easy Apply : ${stats.easyApply}`);
  console.log(`  有 ATS/外链      : ${stats.withApplyUrl}`);
  const atsLine = Object.entries(stats.byAts)
    .map(([k, v]) => `${k}×${v}`)
    .join('  ');
  if (atsLine) console.log(`  ATS 分布         : ${atsLine}`);
  if (detailFailures) console.log(`  详情失败         : ${detailFailures}（详情字段为空，可在下次重试）`);
  console.log(`  报告             : ${path.relative(root, outFile)}`);

  if (boards) {
    console.log(
      `  boards           : 新增 ${boards.created.length}，更新 ${boards.updated.length}` +
        (boards.created.length ? ` → ${boards.created.join(', ')}` : '') +
        (boards.skipped.length ? `，跳过 ${boards.skipped.length}（聚合站/不可监控）` : ''),
    );
  }

  const weak = report.jobs.filter((j) => j.jobState && j.jobState !== 'LISTED');
  if (weak.length) console.log(`  注意             : ${weak.length} 条不是 LISTED 状态`);
} catch (e) {
  console.error(`\n失败: ${e.message}`);
  process.exit(1);
}