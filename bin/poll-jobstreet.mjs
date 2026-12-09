#!/usr/bin/env node
/**
 * JobStreet 定向企业海外岗位采集器（GraphQL 纯 API）。
 *
 * 只用 GraphQL：scripts/jobstreet_graphql.py 用 curl_cffi（impersonate=chrome）调
 * https://my.jobstreet.com/graphql 的 JobSearchV7Shadow。
 * 不需要浏览器、登录、Cookie；REST /api/jobsearch 是硬 403；Playwright/SSR 已删除。
 *
 *   pnpm run jobstreet:poll -- --sites=MY,SG --sample=5
 *   pnpm run jobstreet:poll -- --ids=ACC-00502 --dry-run
 *   pnpm run jobstreet:poll -- --pages=2 --page-size=30
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JobStreetGraphQLClient } from '../src/jobstreet/graphql-client.mjs';
import { classifyJobLocation } from '../src/geo/classify-location.mjs';
import { parseArgs, num } from '../src/args.mjs';
import { mergeRoutingPatchesSync, writeJsonAtomicSync } from '../src/routing-lock.mjs';
import { exportLeads } from './export-leads.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { flags } = parseArgs();

const MASTER_PATH = path.join(root, 'data', 'companies', 'master.json');
const ROUTING_PATH = path.join(root, 'data', 'companies', 'routing.json');
const OUT_PATH = path.join(root, 'data', 'jobstreet-jobs.json');

const JOBSTREET_SITES = [
  { siteKey: 'MY-Main', country: 'MY', locale: 'en-MY', timezone: 'Asia/Kuala_Lumpur', fallbackLoc: 'Malaysia', baseUrl: 'https://my.jobstreet.com' },
  { siteKey: 'SG-Main', country: 'SG', locale: 'en-SG', timezone: 'Asia/Singapore', fallbackLoc: 'Singapore', baseUrl: 'https://sg.jobstreet.com' },
  { siteKey: 'ID-Main', country: 'ID', locale: 'id-ID', timezone: 'Asia/Jakarta', fallbackLoc: 'Indonesia', baseUrl: 'https://id.jobstreet.com' },
  { siteKey: 'PH-Main', country: 'PH', locale: 'en-PH', timezone: 'Asia/Manila', fallbackLoc: 'Philippines', baseUrl: 'https://ph.jobstreet.com' },
  { siteKey: 'TH-Main', country: 'TH', locale: 'th-TH', timezone: 'Asia/Bangkok', fallbackLoc: 'Thailand', baseUrl: 'https://th.jobstreet.com' },
  { siteKey: 'HK-Main', country: 'HK', locale: 'en-HK', timezone: 'Asia/Hong_Kong', fallbackLoc: 'Hong Kong', baseUrl: 'https://hk.jobstreet.com' },
];

const CORP_SUFFIX_RE =
  /\b(co\.?|ltd\.?|inc\.?|corp\.?|corporation|llc|plc|gmbh|limited|group|holdings?|technology|technologies|international|global|china|sdn\.?\s*bhd\.?|pte\.?\s*ltd\.?)\b/gi;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

function normalizeName(s) {
  return String(s || '')
    .replace(/\([^)]*\)|（[^）]*）/g, ' ')
    .replace(CORP_SUFFIX_RE, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
}

function cleanSearchTerm(name) {
  const s = String(name || '')
    .replace(/\([^)]*\)|（[^）]*）/g, ' ')
    .replace(CORP_SUFFIX_RE, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.-]+|[\s,.-]+$/g, '');
  return s || String(name || '').trim();
}

function employerMatches(empName, targetNorms) {
  const empNorm = normalizeName(empName);
  if (empNorm.length < 2) return false;
  for (const tn of targetNorms) {
    if (!tn || tn.length < 2) continue;
    if (empNorm === tn) return true;
    if (tn.length >= 4 && (empNorm.includes(tn) || tn.includes(empNorm))) return true;
  }
  return false;
}

async function main() {
  const sample = num(flags.sample, 0);
  const limitArg = num(flags.limit, 100);
  const targetTotal = num(flags['target-total'], 0);
  const flushEvery = Math.max(1, num(flags['flush-every'], 50));
  const force = Boolean(flags.force);
  const dryRun = Boolean(flags['dry-run']);
  const noExport = Boolean(flags['no-export']);
  const pages = Math.max(1, num(flags.pages, 1));
  const pageSize = Math.max(10, Math.min(100, num(flags['page-size'], 30)));
  const concurrency = Math.max(1, Math.min(6, num(flags.concurrency, 1)));

  const siteFilter = flags.sites
    ? String(flags.sites)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : null;
  const sites = siteFilter
    ? JOBSTREET_SITES.filter((s) => siteFilter.includes(s.country) || siteFilter.includes(s.siteKey))
    : JOBSTREET_SITES;
  if (!sites.length) {
    console.error(`--sites=${flags.sites} 没有匹配到任何站点（可选 ${JOBSTREET_SITES.map((s) => s.country).join(',')}）`);
    process.exit(1);
  }

  const master = JSON.parse(fs.readFileSync(MASTER_PATH, 'utf8'));
  const routing = JSON.parse(fs.readFileSync(ROUTING_PATH, 'utf8'));
  const store = fs.existsSync(OUT_PATH)
    ? JSON.parse(fs.readFileSync(OUT_PATH, 'utf8'))
    : { updatedAt: null, companies: {} };

  const alreadyPolled = Object.values(routing.companies).filter((rt) => rt.lastJobstreetAt).length;
  const limit = targetTotal > 0 ? Math.max(0, targetTotal - alreadyPolled) : sample || limitArg;
  const staleCutoff = Date.now() - 7 * 86400 * 1000;

  let targets = [];
  if (flags.ids) {
    const ids = new Set(
      String(flags.ids)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
    targets = master.companies.filter((c) => ids.has(c.id));
  } else if (sample > 0) {
    for (const c of master.companies) {
      const rt = routing.companies[c.id] || {};
      if ((rt.lastOverseasJobsCount || 0) > 0) targets.push(c);
      if (targets.length >= sample) break;
    }
  } else {
    for (const c of master.companies) {
      const rt = routing.companies[c.id] || {};
      if (!force && rt.lastJobstreetAt) {
        if (targetTotal > 0) continue;
        const ts = Date.parse(rt.lastJobstreetAt);
        if (!Number.isNaN(ts) && ts > staleCutoff) continue;
      }
      targets.push(c);
      if (targets.length >= limit) break;
    }
  }

  if (!targets.length) {
    console.log(`已累计 JobStreet 扫描 ${alreadyPolled} 家，暂无待扫描企业。`);
    return;
  }

  const clients = Array.from({ length: concurrency }, () => new JobStreetGraphQLClient({ root }));
  await clients[0].start();

  const probe = await clients[0].searchJobs({ site: sites[0], text: 'Huawei', pageSize: 10 });
  if (probe.status !== 200) {
    clients[0].close();
    throw new Error(
      `GraphQL 自检失败（status=${probe.status} ${probe.error || ''}）。` +
        '检查 .venv 是否装了 curl_cffi；本机若用 Clash/Surge，确认系统代理已开，或设置 JOBSTREET_PROXY_URL=direct 强制直连。',
    );
  }
  if (clients.length > 1) {
    await Promise.all(clients.slice(1).map((cl) => cl.start()));
  }
  console.log(
    `[JobStreet GraphQL] proxy=${probe.proxy || 'direct'} | pageSize=${pageSize} | pages=${pages} | 并发=${concurrency} | 站点=${sites
      .map((s) => s.country)
      .join(',')} | 自检通过（${probe.total} 条）`,
  );

  const goalTotal = targetTotal > 0 ? targetTotal : alreadyPolled + targets.length;
  console.log(`[JobStreet 启动] 已扫 ${alreadyPolled} 家 | 本次待扫 ${targets.length} 家 (目标 ${goalTotal}) | 并发=${concurrency}`);

  let done = 0;
  let hitsComp = 0;
  let hitsJobs = 0;
  let dirtyRouting = {};
  const tStart = Date.now();

  const saveState = (runExport = false) => {
    if (dryRun) return;
    const nowIso = new Date().toISOString();
    store.updatedAt = nowIso;
    if (Object.keys(dirtyRouting).length > 0) {
      mergeRoutingPatchesSync(ROUTING_PATH, dirtyRouting);
      dirtyRouting = {};
    }
    writeJsonAtomicSync(OUT_PATH, store);
    if (runExport && !noExport) {
      const ex = exportLeads(root, { quiet: true });
      console.log(`导出 Excel: ${ex.jobsCount} 条岗位, ${ex.companiesCount} 家企业 -> data/clean/海外在招线索_交付版.xlsx`);
    }
  };

  let nextIdx = 0;

  async function runCompany(client, c) {
    const t0 = Date.now();
    const what = cleanSearchTerm(c.name);
    const targetNorms = [normalizeName(c.name)];
    if (c.alias) {
      for (const a of String(c.alias).split(/[;/|]/)) targetNorms.push(normalizeName(a));
    }
    if (c.domain) {
      const domPrefix = c.domain.split('.')[0];
      if (domPrefix && domPrefix.length >= 4) targetNorms.push(domPrefix.toLowerCase());
    }

    const seenIds = new Set();
    const matchedJobs = [];
    let allFailed = true;

    for (const site of sites) {
      let items = [];
      let ok = false;

      for (let p = 1; p <= pages; p++) {
        let res;
        try {
          res = await client.searchJobs({ site, text: what, page: p, pageSize });
        } catch (e) {
          console.log(`\n[${site.siteKey}] GraphQL 失败: ${e.message}`);
          break;
        }
        if (res.status !== 200) {
          console.log(`\n[${site.siteKey}] GraphQL status=${res.status} ${res.error || ''}`);
          break;
        }
        ok = true;
        const batch = res.items || [];
        items.push(...batch);
        if (batch.length < pageSize) break;
        if (pages > 1) await sleep(rand(200, 400));
      }

      if (ok) allFailed = false;

      for (const item of items) {
        const jid = String(item.jobId || '').trim();
        if (!jid || seenIds.has(jid)) continue;
        if (!employerMatches(item.employer, targetNorms)) continue;

        const locText = item.location || site.fallbackLoc;
        const geo = classifyJobLocation({ location: locText, title: item.title });
        if (!geo.isOverseas) continue;
        seenIds.add(jid);

        matchedJobs.push({
          jobId: jid,
          title: item.title || '',
          employer: item.employer || '',
          location: locText,
          country: site.country,
          url: item.url || `${site.baseUrl}/job/${jid}`,
          postedAt: item.postedAt || '',
          lastSeenAt: new Date().toISOString(),
        });
      }
      await sleep(rand(250, 600));
    }

    done++;
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    const etaS = Math.round(((Date.now() - tStart) / done / 1000) * (targets.length - done));

    if (allFailed) {
      console.log(
        `[${done}/${targets.length} | 累计 ${alreadyPolled + done}/${goalTotal} | ETA ${Math.floor(etaS / 60)}m${etaS % 60}s] ${c.name} (${c.id}): 全部站点请求失败，跳过记录 (${elapsed}s)`,
      );
      return;
    }

    const nowIso = new Date().toISOString();
    const patch = {
      id: c.id,
      name: c.name,
      lastJobstreetAt: nowIso,
      lastJobstreetJobsCount: matchedJobs.length,
    };
    routing.companies[c.id] = { ...(routing.companies[c.id] || {}), ...patch };
    dirtyRouting[c.id] = patch;

    store.companies[c.id] = {
      companyId: c.id,
      companyName: c.name,
      domain: c.domain || '',
      tier: c.tier || '',
      polledAt: nowIso,
      overseasCount: matchedJobs.length,
      jobs: matchedJobs,
    };

    if (matchedJobs.length > 0) {
      hitsComp++;
      hitsJobs += matchedJobs.length;
    }

    console.log(
      `[${done}/${targets.length} | 累计 ${alreadyPolled + done}/${goalTotal} | ETA ${Math.floor(etaS / 60)}m${etaS % 60}s] ${c.name} (${c.id}, q='${what}'): 命中 ${matchedJobs.length} 岗 (${elapsed}s)`,
    );

    if (done % flushEvery === 0) saveState(true);
  }

  const onSig = () => {
    saveState(false);
    for (const cl of clients) cl.close();
    process.exit(130);
  };
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);

  try {
    await Promise.all(
      clients.map(async (cl) => {
        while (nextIdx < targets.length) {
          const c = targets[nextIdx++];
          await runCompany(cl, c);
          await sleep(rand(200, 500));
        }
      }),
    );
  } finally {
    saveState(true);
    for (const cl of clients) cl.close();
  }

  console.log(`\n=== JobStreet 轮询完成: ${done} 家 | 命中 ${hitsComp} 家共 ${hitsJobs} 岗 ===`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
