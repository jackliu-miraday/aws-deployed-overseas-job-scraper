import fs from 'node:fs';
import path from 'node:path';
import { launchLinkedInContext, ROOT, storagePath } from './browser.mjs';
import { searchJobCards, fetchJobDetails, normalizeJob } from './api.mjs';
import { writeJson } from '../store.mjs';
import { syncBoardsFromJobs } from '../ats/boards.mjs';

function summarizeJobs(jobs) {
  const byAts = {};
  for (const j of jobs) {
    if (j.ats) byAts[j.ats] = (byAts[j.ats] || 0) + 1;
  }
  return {
    total: jobs.length,
    easyApply: jobs.filter((j) => j.easyApply).length,
    withApplyUrl: jobs.filter((j) => j.applyUrl).length,
    byAts,
  };
}

function writeFailureDebug(root, info) {
  try {
    const dir = path.join(root, 'data', 'debug');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `failure-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify(info, null, 2));
    return file;
  } catch {
    return null;
  }
}

/**
 * 跑一次抓取：搜索列表 → 批量详情 → 归一 → report.json。
 * @param {{root?:string, keywords?:string, location?:string, limit?:number,
 *          concurrency?:number, headless?:boolean, register?:boolean,
 *          outFile?:string, onProgress?:(msg:string)=>void}} opts
 */
export async function runScrape(opts = {}) {
  const {
    root = ROOT,
    keywords = '出海',
    location = '',
    limit = 25,
    concurrency = 4,
    headless = true,
    register = false,
    outFile = path.join(root, 'data', 'reports', 'report.json'),
    onProgress = () => {},
  } = opts;

  const state = storagePath(root);
  if (!fs.existsSync(state)) {
    throw new Error(
      `缺少 LinkedIn 会话: ${state}\n` +
        '把浏览器导出的 Cookie 放到 .auth/linkedin-cookies.json，然后跑: npm run auth:import',
    );
  }

  const started = Date.now();
  const { browser, ctx } = await launchLinkedInContext({ storageState: state, headless });

  try {
    const page = await ctx.newPage();
    await page.goto('https://www.linkedin.com/jobs/', {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });

    const csrf =
      (await ctx.cookies('https://www.linkedin.com'))
        .find((c) => c.name === 'JSESSIONID')
        ?.value?.replace(/^"|"$/g, '') || '';

    onProgress(`搜索「${keywords}」${location ? ` @ ${location}` : ''} ...`);
    const { cards, status } = await searchJobCards(page, { keywords, location, limit });
    if (!cards.length) {
      throw new Error(
        `没有搜到职位（接口状态 ${status}）。可能是关键词太窄、被限流，或会话失效。`,
      );
    }

    onProgress(`拿到 ${cards.length} 个职位，批量拉详情（并发 ${concurrency}）...`);
    const details = await fetchJobDetails(page, cards.map((c) => c.jobId), {
      concurrency,
      csrf,
    });

    const jobs = cards.map((c) => normalizeJob(c, details[c.jobId]?.data));
    const report = {
      scrapedAt: new Date().toISOString(),
      keywords,
      location,
      elapsedMs: Date.now() - started,
      count: jobs.length,
      jobs,
    };

    writeJson(outFile, report);

    let boards = null;
    if (register) boards = syncBoardsFromJobs(root, jobs);

    return {
      report,
      outFile,
      boards,
      stats: summarizeJobs(jobs),
      detailFailures: Object.values(details).filter((d) => !d.ok).length,
    };
  } catch (e) {
    const debugFile = writeFailureDebug(root, {
      at: new Date().toISOString(),
      keywords,
      location,
      error: String(e.message || e),
      stack: e.stack,
    });
    if (debugFile) e.message += `\n调试信息: ${debugFile}`;
    throw e;
  } finally {
    await browser.close();
  }
}