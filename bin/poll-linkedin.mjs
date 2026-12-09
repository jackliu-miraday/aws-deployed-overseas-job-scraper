#!/usr/bin/env node
/**
 * 按企业主表定向轮询 LinkedIn 在招岗位（支持断点续传、并发控制、失败跳过、每 50 家增量写 Excel）
 *
 *   pnpm run linkedin:poll -- --target-total=500 --concurrency=3
 *   pnpm run linkedin:poll -- --tier=P1 --limit=100 --concurrency=3
 *   pnpm run linkedin:poll -- --ids=ACC-04942,ACC-04944
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchLinkedInContext, storagePath } from '../src/linkedin/browser.mjs';
import {
  searchVoyagerCompanyJobs,
  FOCUS_OVERSEAS_GEOS,
  EXTENDED_OVERSEAS_GEOS,
  fetchJobDetails,
  normalizeJob,
  resolveCompanyIdBySlug,
} from '../src/linkedin/api.mjs';
import {
  loadProxyUrl,
  searchGuestJobsViaProxy,
  fetchWithProxyRotation,
  parseGuestJobDetailHtml,
} from '../src/linkedin/guest-proxy.mjs';
import { classifyJobLocation } from '../src/geo/classify-location.mjs';
import { parseBoard } from '../src/ats/classify.mjs';
import { syncBoardsFromJobs } from '../src/ats/boards.mjs';
import { parseArgs, num } from '../src/args.mjs';
import { mergeRoutingPatchesSync, writeJsonAtomicSync } from '../src/routing-lock.mjs';
import { exportLeads } from './export-leads.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { flags } = parseArgs();

const MASTER_PATH = path.join(root, 'data', 'companies', 'master.json');
const ROUTING_PATH = path.join(root, 'data', 'companies', 'routing.json');
const JOBS_OUT_PATH = path.join(root, 'data', 'linkedin-jobs.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

const GUEST_REGIONS = [
  'United States',
  'Europe',
  'Singapore',
  'Hong Kong',
  'United Kingdom',
];

const master = JSON.parse(fs.readFileSync(MASTER_PATH, 'utf8'));
const routing = JSON.parse(fs.readFileSync(ROUTING_PATH, 'utf8'));
const existingStore = fs.existsSync(JOBS_OUT_PATH)
  ? JSON.parse(fs.readFileSync(JOBS_OUT_PATH, 'utf8'))
  : { updatedAt: null, companies: {} };

const jobsPerCompany = num(flags['jobs-limit'], 30);
const flushEvery = Math.max(1, num(flags['flush-every'], 50));
const concurrency = Math.max(1, Math.min(8, num(flags.concurrency, 1)));
const fTpr = flags.tpr ? String(flags.tpr) : '';
const force = Boolean(flags.force);
const noExport = Boolean(flags['no-export']);
const headless = !(flags.headless === '0' || process.env.HEADLESS === '0');

const proxyUrl = loadProxyUrl(root);
const mode = flags.mode ? String(flags.mode) : 'voyager';
const regionScope = String(flags.regions || 'all'); // 'all' (16 overseas regions) | 'focus' (7 core regions)
const voyagerGeos = regionScope === 'focus' ? FOCUS_OVERSEAS_GEOS : EXTENDED_OVERSEAS_GEOS;
if (mode === 'proxy' && !proxyUrl) {
  console.error('指定了 --mode=proxy 但未配置 LINKEDIN_PROXY_URL');
  process.exit(1);
}

const alreadyPolledCount = Object.values(routing.companies).filter((rt) => rt.lastLinkedinAt).length;
const targetTotal = flags['target-total'] ? num(flags['target-total'], 0) : 0;
const limitCompanies = targetTotal > 0
  ? Math.max(0, targetTotal - alreadyPolledCount)
  : num(flags.limit || flags.sample, 15);

let targets = [];
if (flags.ids) {
  const idSet = new Set(String(flags.ids).split(',').map((s) => s.trim()));
  targets = master.companies.filter((c) => idSet.has(c.id));
} else if (flags.sample) {
  const wl = master.companies.filter((c) => c.source.includes('白名单') && c.linkedinSlug);
  const p1 = master.companies.filter((c) => c.tier.startsWith('P1') && !c.source.includes('白名单') && c.linkedinSlug);
  const p3 = master.companies.filter((c) => c.tier.startsWith('P3') && c.linkedinSlug);
  targets = [...wl.slice(0, 8), ...p1.slice(0, 10), ...p3.slice(0, 10)].slice(0, limitCompanies);
} else if (limitCompanies > 0) {
  const tierPrefix = flags.tier ? String(flags.tier) : '';
  const staleCutoff = Date.now() - 7 * 86400_000;
  targets = master.companies.filter((c) => {
    if (!c.linkedinSlug && !c.linkedinMemberId) return false;
    if (tierPrefix && !c.tier.startsWith(tierPrefix)) return false;
    if (force) return true;
    const rt = routing.companies[c.id];
    if (rt?.strategy === 'ATS_DIRECT') return false;
    if (rt?.lastLinkedinAt) {
      if (targetTotal > 0) return false;
      if (Date.parse(rt.lastLinkedinAt) > staleCutoff) return false;
    }
    return true;
  });
  targets = targets.slice(0, limitCompanies);
}

if (!targets.length) {
  console.log(`当前已累计扫描 ${alreadyPolledCount} 家，已达到目标或暂无待扫描企业。`);
  process.exit(0);
}

const goalTotal = targetTotal > 0 ? targetTotal : alreadyPolledCount + targets.length;
console.log(
  `[启动] 已累计扫描 ${alreadyPolledCount} 家 | 本次从「${targets[0].name} (${targets[0].id})」开始 | ` +
    `待扫 ${targets.length} 家（目标累计 ${goalTotal} 家）| 模式=${mode} | 并发=${concurrency} | 每 ${flushEvery} 家写一次 Excel`,
);

const needsIdLookup = targets.some((c) => !c.linkedinMemberId && !routing.companies[c.id]?.linkedinMemberId);
let browser = null;
let browserCtx = null;
let csrf = '';

if (mode === 'voyager' || needsIdLookup) {
  const state = storagePath(root);
  if (!fs.existsSync(state)) {
    if (mode === 'voyager') {
      console.error(`缺少 LinkedIn 会话: ${state}，请先运行 pnpm run auth:import`);
      process.exit(1);
    }
  } else {
    const launched = await launchLinkedInContext({ storageState: state, headless });
    browser = launched.browser;
    browserCtx = launched.ctx;
    const initPage = await browserCtx.newPage();
    await initPage.goto('https://www.linkedin.com/jobs/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    csrf =
      (await browserCtx.cookies('https://www.linkedin.com'))
        .find((c) => c.name === 'JSESSIONID')
        ?.value?.replace(/^"|"$/g, '') || '';
    await initPage.close();
  }
}

let completed = 0;
let totalOverseasJobs = 0;
let companiesWithOverseas = 0;
let skippedErrors = 0;
let newBoardsCreated = [];
let fatalStop = false;
let dirtyRouting = {};
const batchStartedAt = Date.now();

function flushState(forceExport = false) {
  const nowIso = new Date().toISOString();
  if (Object.keys(dirtyRouting).length > 0) {
    mergeRoutingPatchesSync(ROUTING_PATH, dirtyRouting);
    dirtyRouting = {};
  }
  existingStore.updatedAt = nowIso;
  writeJsonAtomicSync(JOBS_OUT_PATH, existingStore);
  if (forceExport && !noExport) {
    const exp = exportLeads(root, { quiet: true });
    console.log(
      `  [Checkpoint @ 累计 ${alreadyPolledCount + completed}/${goalTotal}] 已增量写入 Excel/CSV -> ${exp.companiesCount} 家在招企业, ${exp.jobsCount} 条海外岗`,
    );
  }
}

function fmtEta(done, total) {
  if (!done) return '--';
  const elapsedSec = (Date.now() - batchStartedAt) / 1000;
  const remSec = Math.round((elapsedSec / done) * (total - done));
  const m = Math.floor(remSec / 60);
  const s = remSec % 60;
  return m > 0 ? `${m}m${s}s` : `${s}s`;
}

async function processCompany(c, page) {
  const t0 = Date.now();
  const rt = routing.companies[c.id] || { id: c.id, name: c.name, domain: c.domain, linkedinSlug: c.linkedinSlug };

  let companyId = c.linkedinMemberId || rt.linkedinMemberId;
  if (!companyId && c.linkedinSlug && page) {
    companyId = await resolveCompanyIdBySlug(page, c.linkedinSlug, csrf);
    if (companyId) rt.linkedinMemberId = companyId;
    await sleep(rand(250, 500));
  }

  if (!companyId) {
    const patch = {
      id: c.id,
      name: c.name,
      domain: c.domain,
      linkedinSlug: c.linkedinSlug,
      lastLinkedinAt: new Date().toISOString(),
      lastLinkedinStatus: 'NO_COMPANY_ID',
    };
    routing.companies[c.id] = { ...rt, ...patch };
    dirtyRouting[c.id] = patch;
    skippedErrors++;
    return { status: 'SKIP_NO_ID', cards: 0, overseas: 0, elapsed: Date.now() - t0 };
  }

  let cards = [];
  let proxy429Count = 0;
  if (mode === 'proxy') {
    const seen = new Set();
    for (const locName of GUEST_REGIONS) {
      try {
        const part = await searchGuestJobsViaProxy({
          companyId,
          location: locName,
          fTpr,
          limit: Math.min(20, jobsPerCompany),
          proxyUrl,
        });
        for (const item of part) {
          if (!seen.has(item.jobId)) {
            seen.add(item.jobId);
            cards.push(item);
          }
        }
      } catch (e) {
        if (e.proxyStatus === 407 || e.proxyStatus === 456) throw e;
        if (e.status === 429) proxy429Count++;
      }
      await sleep(rand(800, 1400));
    }
  } else {
    const res = await searchVoyagerCompanyJobs(page, {
      companyId,
      geos: voyagerGeos,
      limitPerGeo: Math.min(25, jobsPerCompany),
      csrf,
    });
    cards = res.cards || [];
  }

  const classifiedCards = cards.map((card) => ({
    card,
    geo: classifyJobLocation({ location: card.location, title: card.title }),
  }));
  const overseasCards = classifiedCards.filter((x) => x.geo.isOverseas);

  let overseasJobs = [];
  if (mode === 'proxy') {
    const detailMap = {};
    for (const { card } of overseasCards.slice(0, 10)) {
      try {
        const html = await fetchWithProxyRotation(
          `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${card.jobId}`,
          proxyUrl,
          { retries: 3 },
        );
        detailMap[card.jobId] = parseGuestJobDetailHtml(html, card.jobId);
      } catch {}
      await sleep(rand(250, 500));
    }
    overseasJobs = overseasCards.map(({ card, geo }) => {
      const det = detailMap[card.jobId];
      const applyUrl = det?.applyUrl || null;
      const board = applyUrl ? parseBoard(applyUrl) : null;
      return {
        jobId: card.jobId,
        title: card.title,
        company: card.company || c.name,
        location: card.location || det?.location || '',
        listedAt: card.listedAt || null,
        linkedinJobUrl: card.url || `https://www.linkedin.com/jobs/view/${card.jobId}`,
        applyUrl,
        ats: board?.ats || null,
        atsToken: board?.token || null,
        boardKey: board ? `${board.ats}:${board.token}` : null,
        boardUrl: board?.boardUrl || null,
        boardHost: board?.host || null,
        geoClass: geo.geoClass,
        jobTier: geo.tier,
        jobTierLabel: geo.tierLabel,
        countries: geo.countries,
        focusRegions: geo.focusRegions,
        lastSeenAt: new Date().toISOString(),
      };
    });
  } else {
    const detailIds = overseasCards.slice(0, 15).map((x) => x.card.jobId);
    const details = detailIds.length ? await fetchJobDetails(page, detailIds, { concurrency: 2, csrf }) : {};
    overseasJobs = overseasCards.map(({ card, geo }) => {
      const norm = normalizeJob(card, details[card.jobId]?.data);
      return {
        ...norm,
        geoClass: geo.geoClass,
        jobTier: geo.tier,
        jobTierLabel: geo.tierLabel,
        countries: geo.countries,
        focusRegions: geo.focusRegions,
        lastSeenAt: new Date().toISOString(),
      };
    });
  }

  const synced = syncBoardsFromJobs(root, overseasJobs, { source: `linkedin_${mode}` });
  if (synced.created.length) newBoardsCreated.push(...synced.created);

  const atsJob = overseasJobs.find((j) => j.boardKey && j.ats);
  if (atsJob) {
    rt.strategy = 'ATS_DIRECT';
    rt.ats = atsJob.ats;
    rt.boardKey = atsJob.boardKey;
    rt.boardUrl = atsJob.boardUrl;
  }

  const nowIso = new Date().toISOString();
  const patch = {
    id: c.id,
    name: c.name,
    domain: c.domain,
    linkedinSlug: c.linkedinSlug,
    ...(rt.linkedinMemberId ? { linkedinMemberId: rt.linkedinMemberId } : {}),
    ...(atsJob
      ? {
          strategy: 'ATS_DIRECT',
          ats: atsJob.ats,
          boardKey: atsJob.boardKey,
          boardUrl: atsJob.boardUrl,
        }
      : {}),
    lastLinkedinAt: nowIso,
    lastLinkedinStatus: 'OK',
    lastError: null,
    lastOverseasJobsCount: overseasJobs.length,
  };
  routing.companies[c.id] = { ...rt, ...patch };
  dirtyRouting[c.id] = patch;

  existingStore.companies[c.id] = {
    companyId: c.id,
    companyName: c.name,
    domain: c.domain,
    tier: c.tier,
    linkedinCompanyId: companyId,
    polledAt: nowIso,
    totalScanned: cards.length,
    overseasCount: overseasJobs.length,
    jobs: overseasJobs,
  };

  totalOverseasJobs += overseasJobs.length;
  if (overseasJobs.length > 0) companiesWithOverseas++;

  return {
    status: 'OK',
    companyId,
    cards: cards.length,
    overseas: overseasJobs.length,
    proxy429Count,
    atsKey: atsJob?.boardKey || null,
    elapsed: Date.now() - t0,
  };
}

let cursor = 0;
async function worker(workerId) {
  const page = browserCtx ? await browserCtx.newPage() : null;
  if (page) {
    await page.goto('https://www.linkedin.com/jobs/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  }
  try {
    while (!fatalStop) {
      const idx = cursor++;
      if (idx >= targets.length) break;
      const c = targets[idx];
      let outcome;
      try {
        outcome = await processCompany(c, page);
      } catch (e) {
        if (e.proxyStatus === 407 || e.proxyStatus === 456 || String(e.message).includes('429')) {
          console.error(`[Worker-${workerId}] 触发限流/代理鉴权异常 (${e.message})，安全暂停本轮并保留断点！`);
          fatalStop = true;
          break;
        }
        // 单家失败记录原因并跳过，继续下一家
        const errText = String(e.message || e).slice(0, 200);
        const patch = {
          id: c.id,
          name: c.name,
          domain: c.domain,
          lastLinkedinAt: new Date().toISOString(),
          lastLinkedinStatus: 'ERROR',
          lastError: errText,
        };
        routing.companies[c.id] = { ...(routing.companies[c.id] || {}), ...patch };
        dirtyRouting[c.id] = patch;
        skippedErrors++;
        outcome = { status: 'ERROR', error: errText, elapsed: 0 };
      }

      completed++;
      const totalDone = alreadyPolledCount + completed;
      const pct = ((totalDone / goalTotal) * 100).toFixed(1);
      const eta = fmtEta(completed, targets.length);
      if (outcome.status === 'OK') {
        console.log(
          `[${completed}/${targets.length} | 累计 ${totalDone}/${goalTotal} (${pct}%) | ETA ${eta}] ` +
            `${c.name} (${c.id}, f_C=${outcome.companyId}): 扫到 ${outcome.cards} 岗 -> 海外 ${outcome.overseas} 岗 (${(outcome.elapsed / 1000).toFixed(1)}s)` +
            (outcome.proxy429Count ? ` (proxy429=${outcome.proxy429Count})` : '') +
            (outcome.atsKey ? ` [发现ATS: ${outcome.atsKey}]` : ''),
        );
      } else if (outcome.status === 'SKIP_NO_ID') {
        console.log(
          `[${completed}/${targets.length} | 累计 ${totalDone}/${goalTotal} (${pct}%) | ETA ${eta}] ` +
            `${c.name} (${c.id}) -> 跳过（无法解析 companyId）`,
        );
      } else {
        console.log(
          `[${completed}/${targets.length} | 累计 ${totalDone}/${goalTotal} (${pct}%) | ETA ${eta}] ` +
            `${c.name} (${c.id}) -> 跳过（异常: ${outcome.error}）`,
        );
      }

      flushState(completed % flushEvery === 0);
      await sleep(rand(1500, 3000));
    }
  } finally {
    if (page) await page.close().catch(() => {});
  }
}

const onSig = () => {
  flushState(false);
  process.exit(130);
};
process.once('SIGINT', onSig);
process.once('SIGTERM', onSig);

try {
  await Promise.all(
    Array.from({ length: Math.min(concurrency, targets.length) }, (_, idx) => worker(idx + 1)),
  );
} finally {
  if (browser) await browser.close();
  flushState(true);
}

console.log('\n=== LinkedIn 定向轮询完成（对账汇总） ===');
console.log(`本次处理: ${completed}/${targets.length} 家 | 命中海外岗: ${companiesWithOverseas} 家 | 失败/无ID跳过: ${skippedErrors} 家`);
console.log(`本轮新增海外岗: ${totalOverseasJobs} 条 | 累计总扫描: ${alreadyPolledCount + completed}/${master.companies.length} 家`);
if (newBoardsCreated.length) console.log(`新注册可监控 ATS: ${newBoardsCreated.join(', ')}`);
console.log(`断点状态 -> ${path.relative(root, ROUTING_PATH)}`);
console.log(`岗位落盘 -> ${path.relative(root, JOBS_OUT_PATH)}`);
