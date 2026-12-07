#!/usr/bin/env node
/**
 * 启发式企业名单官网 ATS 批量探测器（带路由持久化，避免重复探测）
 *
 *   node bin/probe-master.mjs --sample=80
 *   node bin/probe-master.mjs --limit=50 --tier=P1
 *   node bin/probe-master.mjs --ids=ACC-00403,ACC-00110 --force
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, num } from '../src/args.mjs';
import { parseBoard } from '../src/ats/classify.mjs';
import { MONITORABLE_ATS } from '../src/ats/boards.mjs';
import { upsertBoard } from '../src/store.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { flags } = parseArgs();

const MASTER_PATH = path.join(root, 'data', 'companies', 'master.json');
const ROUTING_PATH = path.join(root, 'data', 'companies', 'routing.json');

const CN_ATS = [
  ['feishu', /jobs\.feishu\.cn|feishu\.cn\/recruit/i],
  ['moka', /app\.mokahr\.com|mokahr\.com/i],
  ['beisen', /beisen\.com|italent\.cn/i],
  ['dayee', /dayee\.com/i],
];

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

async function fetchHtml(url, timeoutMs = 7000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: ac.signal,
      headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
    });
    const ct = res.headers.get('content-type') || '';
    const text = ct.includes('html') || ct.includes('text') || !ct ? await res.text() : '';
    return { ok: res.ok, status: res.status, finalUrl: res.url, html: text.slice(0, 600_000) };
  } catch (e) {
    return { ok: false, status: 0, finalUrl: url, html: '', error: e.name === 'AbortError' ? 'timeout' : (e.cause?.code || e.message) };
  } finally {
    clearTimeout(timer);
  }
}

function extractUrlsAndAts(html, baseUrl) {
  const urls = new Set();
  const careerLinks = new Set();
  const cnAtsHits = new Set();

  // Extract href/src/action URLs
  const attrRe = /(?:href|src|data-src|action)\s*=\s*["']([^"'#\s>]+)["']/gi;
  let m;
  while ((m = attrRe.exec(html)) !== null) {
    const raw = m[1];
    if (raw.startsWith('mailto:') || raw.startsWith('tel:') || raw.startsWith('javascript:') || raw.startsWith('data:')) continue;
    try {
      const abs = new URL(raw, baseUrl).toString();
      urls.add(abs);
      if (/career|job|join|recruit|talent|zhaopin|campus|hire/i.test(abs)) {
        careerLinks.add(abs);
      }
    } catch {}
  }

  // Also scan raw text for embedded ATS domains (e.g. inside JS bundles)
  const rawAtsRe = /https?:\/\/[a-z0-9.-]*(?:greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|smartrecruiters\.com|workable\.com|recruitee\.com|personio\.de|breezy\.hr|mokahr\.com|jobs\.feishu\.cn|beisen\.com)[^\s"'<>)]*/gi;
  while ((m = rawAtsRe.exec(html)) !== null) {
    urls.add(m[0]);
  }

  let parsedAts = null;
  for (const u of urls) {
    const b = parseBoard(u);
    if (b && MONITORABLE_ATS.has(b.ats)) {
      parsedAts = b;
      break;
    }
    for (const [name, re] of CN_ATS) {
      if (re.test(u)) cnAtsHits.add(name);
    }
  }

  return { parsedAts, cnAts: [...cnAtsHits], careerLinks: [...careerLinks] };
}

function pickSample80(companies) {
  const picked = [];
  const seen = new Set();
  const add = (c) => {
    if (!c || seen.has(c.id) || !c.domain) return false;
    seen.add(c.id);
    picked.push(c);
    return true;
  };

  // 1. Whitelist benchmark brands (8)
  for (const c of companies) {
    if (c.source.includes('白名单')) add(c);
  }
  // 2. P1 North America (15)
  let na = 0;
  for (const c of companies) {
    if (na >= 15) break;
    if (c.tier.startsWith('P1') && c.focusRegions.includes('北美') && add(c)) na++;
  }
  // 3. P1 Europe (15)
  let eu = 0;
  for (const c of companies) {
    if (eu >= 15) break;
    if (c.tier.startsWith('P1') && c.focusRegions.includes('欧洲') && add(c)) eu++;
  }
  // 4. P1 SG/MY (15)
  let sgmy = 0;
  for (const c of companies) {
    if (sgmy >= 15) break;
    if (c.tier.startsWith('P1') && c.focusRegions.includes('新马') && add(c)) sgmy++;
  }
  // 5. Fill up to 80 with top P3 giants
  for (const c of companies) {
    if (picked.length >= 80) break;
    if (c.tier.startsWith('P3')) add(c);
  }
  return picked.slice(0, 80);
}

async function probeCompany(c) {
  const candidates = [];
  if (c.website && c.website.startsWith('http')) candidates.push(c.website);
  candidates.push(`https://www.${c.domain}`, `https://${c.domain}`);

  let homeRes = null;
  for (const u of [...new Set(candidates)]) {
    const r = await fetchHtml(u, 6500);
    if (r.ok || (r.status >= 200 && r.status < 400)) {
      homeRes = r;
      break;
    }
    if (!homeRes) homeRes = r;
  }

  if (!homeRes || !homeRes.ok) {
    return {
      id: c.id,
      name: c.name,
      domain: c.domain,
      tier: c.tier,
      status: 'FETCH_ERROR',
      httpStatus: homeRes?.status || 0,
      error: homeRes?.error || `HTTP ${homeRes?.status}`,
    };
  }

  const step1 = extractUrlsAndAts(homeRes.html, homeRes.finalUrl);
  if (step1.parsedAts) {
    return {
      id: c.id,
      name: c.name,
      domain: c.domain,
      tier: c.tier,
      status: 'FOUND_ATS',
      ats: step1.parsedAts,
      careersUrl: homeRes.finalUrl,
    };
  }

  // Probe up to 3 career links + common paths
  const origin = new URL(homeRes.finalUrl).origin;
  const subUrls = [...new Set([
    ...step1.careerLinks.slice(0, 3),
    `${origin}/careers`,
    `${origin}/jobs`,
  ])].slice(0, 4);

  const cnAtsAll = new Set(step1.cnAts);
  let bestCareersUrl = step1.careerLinks[0] || null;

  for (const cu of subUrls) {
    const r2 = await fetchHtml(cu, 6500);
    if (!r2.ok) continue;
    if (!bestCareersUrl && /career|job/i.test(r2.finalUrl)) bestCareersUrl = r2.finalUrl;

    // Check if finalUrl itself redirected to an ATS!
    const redirAts = parseBoard(r2.finalUrl);
    if (redirAts && MONITORABLE_ATS.has(redirAts.ats)) {
      return {
        id: c.id,
        name: c.name,
        domain: c.domain,
        tier: c.tier,
        status: 'FOUND_ATS',
        ats: redirAts,
        careersUrl: r2.finalUrl,
      };
    }

    const s2 = extractUrlsAndAts(r2.html, r2.finalUrl);
    if (s2.parsedAts) {
      return {
        id: c.id,
        name: c.name,
        domain: c.domain,
        tier: c.tier,
        status: 'FOUND_ATS',
        ats: s2.parsedAts,
        careersUrl: r2.finalUrl,
      };
    }
    for (const ca of s2.cnAts) cnAtsAll.add(ca);
  }

  if (cnAtsAll.size > 0) {
    return {
      id: c.id,
      name: c.name,
      domain: c.domain,
      tier: c.tier,
      status: 'FOUND_CN_ATS',
      cnAts: [...cnAtsAll],
      careersUrl: bestCareersUrl || homeRes.finalUrl,
    };
  }

  return {
    id: c.id,
    name: c.name,
    domain: c.domain,
    tier: c.tier,
    status: bestCareersUrl ? 'CAREERS_NO_ATS' : 'NO_CAREERS_LINK',
    careersUrl: bestCareersUrl,
  };
}

const master = JSON.parse(fs.readFileSync(MASTER_PATH, 'utf8'));
const routing = JSON.parse(fs.readFileSync(ROUTING_PATH, 'utf8'));
const force = Boolean(flags.force);
const concurrency = Math.max(1, num(flags.concurrency, 8));

let targets = [];
if (flags.ids) {
  const idSet = new Set(String(flags.ids).split(',').map((s) => s.trim()));
  targets = master.companies.filter((c) => idSet.has(c.id) && c.domain);
} else if (flags.sample) {
  targets = pickSample80(master.companies).slice(0, num(flags.sample, 80));
} else {
  const tierPrefix = flags.tier ? String(flags.tier) : '';
  targets = master.companies.filter((c) => c.domain && (!tierPrefix || c.tier.startsWith(tierPrefix)));
  if (!force) {
    const now = Date.now();
    targets = targets.filter((c) => {
      const rt = routing.companies[c.id];
      if (!rt) return true;
      if (rt.strategy === 'ATS_DIRECT') return false;
      if (rt.probeCooldownUntil && Date.parse(rt.probeCooldownUntil) > now) return false;
      return rt.strategy === 'UNPROBED';
    });
  }
  targets = targets.slice(0, num(flags.limit, 50));
}

console.log(`Probing ${targets.length} companies (concurrency=${concurrency})...`);

const results = [];
let cursor = 0;
async function worker() {
  while (cursor < targets.length) {
    const c = targets[cursor++];
    const res = await probeCompany(c);
    results.push(res);

    // Update routing & register board if monitorable ATS found
    const nowIso = new Date().toISOString();
    const cooldownIso = new Date(Date.now() + 60 * 86400_000).toISOString();
    const rt = routing.companies[c.id] || { id: c.id, name: c.name, domain: c.domain };

    if (res.status === 'FOUND_ATS') {
      const { board } = upsertBoard(root, {
        ats: res.ats.ats,
        token: res.ats.token,
        company: c.name,
        boardUrl: res.ats.boardUrl,
        host: res.ats.host,
        source: 'website_probe',
        sourceUrl: res.careersUrl,
      });
      rt.strategy = 'ATS_DIRECT';
      rt.ats = res.ats.ats;
      rt.boardKey = board.key;
      rt.boardUrl = res.ats.boardUrl;
      rt.careersUrl = res.careersUrl;
      rt.probeStatus = 'FOUND_ATS';
      rt.lastProbedAt = nowIso;
      rt.probeCooldownUntil = null;
      console.log(`  [ATS] ${c.name} (${c.domain}) -> ${board.key}`);
    } else if (res.status === 'FOUND_CN_ATS') {
      rt.strategy = 'CUSTOM_OR_CN_ATS';
      rt.ats = res.cnAts.join(',');
      rt.careersUrl = res.careersUrl;
      rt.probeStatus = 'FOUND_CN_ATS';
      rt.lastProbedAt = nowIso;
      rt.probeCooldownUntil = cooldownIso;
      console.log(`  [CN_ATS] ${c.name} (${c.domain}) -> ${rt.ats}`);
    } else {
      rt.strategy = c.linkedinSlug ? 'LINKEDIN_PRIMARY' : 'MANUAL_CHECK';
      rt.careersUrl = res.careersUrl || null;
      rt.probeStatus = res.status;
      rt.lastProbedAt = nowIso;
      rt.probeCooldownUntil = cooldownIso;
      console.log(`  [${res.status}] ${c.name} (${c.domain})${res.error ? ` (${res.error})` : ''}`);
    }
    routing.companies[c.id] = rt;
  }
}

await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker()));

routing.updatedAt = new Date().toISOString();
fs.writeFileSync(ROUTING_PATH, JSON.stringify(routing, null, 2));

const outDir = path.join(root, 'data', 'careers');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `probe-sample-${Date.now()}.json`);

const summary = {
  total: results.length,
  foundAts: results.filter((r) => r.status === 'FOUND_ATS').length,
  foundCnAts: results.filter((r) => r.status === 'FOUND_CN_ATS').length,
  careersNoAts: results.filter((r) => r.status === 'CAREERS_NO_ATS').length,
  noCareersLink: results.filter((r) => r.status === 'NO_CAREERS_LINK').length,
  fetchError: results.filter((r) => r.status === 'FETCH_ERROR').length,
};

fs.writeFileSync(outFile, JSON.stringify({ summary, results }, null, 2));
console.log('\n=== Probe Summary ===');
console.log(summary);
console.log(`Saved -> ${path.relative(root, outFile)}`);
