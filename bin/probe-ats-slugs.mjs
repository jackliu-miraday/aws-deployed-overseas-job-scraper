#!/usr/bin/env node
/**
 * 纯 HTTP 公开 ATS Slug 主动直连探测器（零浏览器开销、零封号风险）：
 * 针对已扫过 LinkedIn 的 1,000 家企业，用其 LinkedIn_Slug 与主根域名前缀
 * 并发探测 Greenhouse / Ashby / Lever / Workable / SmartRecruiters / Recruitee。
 *
 *   node bin/probe-ats-slugs.mjs --limit=1000 --concurrency=12
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { upsertBoard } from '../src/store.mjs';
import { parseArgs, num } from '../src/args.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { flags } = parseArgs();

const MASTER_PATH = path.join(root, 'data', 'companies', 'master.json');
const ROUTING_PATH = path.join(root, 'data', 'companies', 'routing.json');

const master = JSON.parse(fs.readFileSync(MASTER_PATH, 'utf8'));
const routing = JSON.parse(fs.readFileSync(ROUTING_PATH, 'utf8'));

const limit = num(flags.limit, 1000);
const concurrency = Math.max(1, Math.min(24, num(flags.concurrency, 12)));

const targets = master.companies
  .filter((c) => {
    const rt = routing.companies[c.id];
    if (!rt?.lastLinkedinAt) return false; // 聚焦已扫过 LinkedIn 的 1,000 家
    if (rt.strategy === 'ATS_DIRECT') return false;
    return true;
  })
  .slice(0, limit);

function candidateSlugs(c) {
  const out = new Set();
  const add = (s) => {
    const clean = String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '')
      .replace(/^-+|-+$/g, '');
    if (clean.length >= 3) out.add(clean);
  };
  if (c.linkedinSlug) {
    try {
      const dec = decodeURIComponent(c.linkedinSlug);
      add(dec);
      add(dec.replace(/-(inc|ltd|co|corp|group|official|technology|tech|global|holdings?)+$/g, ''));
      add(dec.replace(/-/g, ''));
    } catch {}
  }
  if (c.domain) {
    const domPart = c.domain.split('.')[0];
    add(domPart);
    add(domPart.replace(/(group|global|tech|china|intl)$/g, ''));
  }
  return [...out].slice(0, 4);
}

async function fetchJsonOk(url, timeoutMs = 5000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ac.signal, headers: { accept: 'application/json' } });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

const VENDORS = [
  {
    ats: 'greenhouse',
    url: (s) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(s)}/jobs?content=false`,
    boardUrl: (s) => `https://job-boards.greenhouse.io/${s}`,
    count: (j) => (Array.isArray(j?.jobs) ? j.jobs.length : 0),
  },
  {
    ats: 'ashby',
    url: (s) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(s)}`,
    boardUrl: (s) => `https://jobs.ashbyhq.com/${s}`,
    count: (j) => (Array.isArray(j?.jobs) ? j.jobs.length : 0),
  },
  {
    ats: 'lever',
    url: (s) => `https://api.lever.co/v0/postings/${encodeURIComponent(s)}?mode=json`,
    boardUrl: (s) => `https://jobs.lever.co/${s}`,
    count: (j) => (Array.isArray(j) ? j.length : 0),
  },
  {
    ats: 'smartrecruiters',
    url: (s) => `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(s)}/postings?limit=5`,
    boardUrl: (s) => `https://jobs.smartrecruiters.com/${s}`,
    count: (j) => Number(j?.totalFound || j?.content?.length || 0),
  },
  {
    ats: 'workable',
    url: (s) => `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(s)}?details=false`,
    boardUrl: (s) => `https://apply.workable.com/${s}/`,
    count: (j) => (Array.isArray(j?.jobs) ? j.jobs.length : 0),
  },
  {
    ats: 'recruitee',
    url: (s) => `https://${encodeURIComponent(s)}.recruitee.com/api/offers/`,
    boardUrl: (s) => `https://${s}.recruitee.com/`,
    count: (j) => (Array.isArray(j?.offers) ? j.offers.length : 0),
  },
];

console.log(`[ATS Slug 直连探测] 待测企业 ${targets.length} 家 (并发=${concurrency}, 6 大公开 ATS)...`);

let done = 0;
let found = 0;
const hits = [];
let cursor = 0;

async function worker() {
  while (cursor < targets.length) {
    const c = targets[cursor++];
    const slugs = candidateSlugs(c);
    let matched = null;

    for (const s of slugs) {
      if (matched) break;
      for (const v of VENDORS) {
        const j = await fetchJsonOk(v.url(s));
        const cnt = j ? v.count(j) : 0;
        if (cnt > 0) {
          matched = { ats: v.ats, token: s, boardUrl: v.boardUrl(s), count: cnt };
          break;
        }
      }
    }

    done++;
    if (matched) {
      found++;
      const { board } = upsertBoard(root, {
        ats: matched.ats,
        token: matched.token,
        company: c.name,
        boardUrl: matched.boardUrl,
        source: 'ats_slug_probe',
      });
      const rt = routing.companies[c.id];
      rt.strategy = 'ATS_DIRECT';
      rt.ats = matched.ats;
      rt.boardKey = board.key;
      rt.boardUrl = matched.boardUrl;
      hits.push({ id: c.id, name: c.name, boardKey: board.key, count: matched.count });
      console.log(`  [${done}/${targets.length}] [HIT] ${c.name} (${c.id}) -> ${board.key} (${matched.count} 岗)`);
    } else if (done % 100 === 0) {
      console.log(`  [${done}/${targets.length}] 进度 ${((done / targets.length) * 100).toFixed(0)}% | 已命中 ${found} 家`);
    }
  }
}

await Promise.all(Array.from({ length: concurrency }, () => worker()));

routing.updatedAt = new Date().toISOString();
fs.writeFileSync(ROUTING_PATH, JSON.stringify(routing, null, 2));

console.log(`\n=== ATS Slug 直连探测完成: 扫描 ${done} 家，新增命中 ${found} 家 ===`);
