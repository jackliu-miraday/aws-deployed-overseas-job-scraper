#!/usr/bin/env node
/**
 * 国产出海 ATS（飞书招聘 / Moka）海外岗位采集器：
 *   读取 routing.json 中 probeStatus === 'FOUND_CN_ATS' 的企业，
 *   拉取在招岗位并经 Step 3 地域解析器过滤，落盘 data/cn-ats-jobs.json。
 *
 *   node bin/poll-cn-ats.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'rebrowser-playwright';
import { classifyJobLocation } from '../src/geo/classify-location.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MASTER_PATH = path.join(root, 'data', 'companies', 'master.json');
const ROUTING_PATH = path.join(root, 'data', 'companies', 'routing.json');
const OUT_PATH = path.join(root, 'data', 'cn-ats-jobs.json');

const master = JSON.parse(fs.readFileSync(MASTER_PATH, 'utf8'));
const routing = JSON.parse(fs.readFileSync(ROUTING_PATH, 'utf8'));
const compById = new Map(master.companies.map((c) => [c.id, c]));

const targets = Object.values(routing.companies).filter((rt) => rt.probeStatus === 'FOUND_CN_ATS' && rt.careersUrl);
if (!targets.length) {
  console.log('routing.json 中暂无 FOUND_CN_ATS 企业。');
  process.exit(0);
}

const existing = fs.existsSync(OUT_PATH)
  ? JSON.parse(fs.readFileSync(OUT_PATH, 'utf8'))
  : { updatedAt: null, companies: {} };

console.log(`准备抓取 ${targets.length} 家国产 ATS 企业（飞书/Moka）...`);

const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function scrapeFeishuSite(page, url) {
  const captured = [];
  let lastCount = 0;
  page.on('response', async (r) => {
    if (r.url().includes('/api/v1/search/job/posts')) {
      try {
        const j = await r.json();
        if (j?.code === 0 && Array.isArray(j.data?.job_post_list)) {
          captured.push(...j.data.job_post_list);
          if (j.data.count) lastCount = Number(j.data.count);
        }
      } catch {}
    }
  });

  const candidateUrls = [];
  if (url.includes('jobs.ecoflow.com')) {
    candidateUrls.push('https://jobs.ecoflow.com/index/position/list', 'https://jobs.ecoflow.com/en/position/list');
  } else {
    candidateUrls.push(url);
  }

  for (const targetUrl of candidateUrls) {
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
    await page.waitForTimeout(3000);

    // If marketing page (e.g. insta360.com/cn/jobs), follow feishu subdomain links (both campus & social/en)
    if (!captured.length && !targetUrl.includes('jobs.feishu.cn')) {
      const feishuLinks = await page.evaluate(() =>
        [...new Set([...document.querySelectorAll('a[href*="jobs.feishu.cn"]')].map((a) => a.href))],
      );
      const best = feishuLinks.find((u) => !u.includes('campus')) || feishuLinks[0];
      if (best) {
        const baseFeishu = new URL(best).origin;
        await page.goto(`${baseFeishu}/index`, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
        await page.waitForTimeout(3000);
        if (!captured.length) {
          await page.goto(best, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
          await page.waitForTimeout(3000);
        }
      }
    }

    // Paginate up to 10 pages to capture overseas jobs beyond page 1
    for (let p = 0; p < 10; p++) {
      const clicked = await page.evaluate(() => {
        const nextBtn =
          document.querySelector('li.atsx-pagination-next:not(.atsx-pagination-disabled) button, li.atsx-pagination-next:not(.atsx-pagination-disabled) a, li.ant-pagination-next:not(.ant-pagination-disabled) button, button[aria-label="Next Page"]:not([disabled])');
        if (nextBtn) {
          nextBtn.click();
          return true;
        }
        return false;
      });
      if (!clicked) break;
      await page.waitForTimeout(1800);
      if (lastCount && captured.length >= lastCount) break;
    }
  }

  const origin = new URL(page.url()).origin;
  const dedup = new Map();
  for (const item of captured) {
    if (!item?.id || !item?.title) continue;
    const cityName = item.city_info?.en_name || item.city_info?.name || '';
    const cityList = (item.city_list || []).map((c) => c.en_name || c.name).filter(Boolean).join(', ');
    const loc = cityList || cityName;
    dedup.set(String(item.id), {
      jobId: String(item.id),
      title: item.title,
      location: loc,
      department: item.job_category?.en_name || item.job_category?.name || null,
      url: `${origin}/index/position/${item.id}/detail`,
      ats: 'feishu',
    });
  }
  return [...dedup.values()];
}

let totalOverseas = 0;
try {
  for (const rt of targets) {
    const c = compById.get(rt.id);
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    let rawJobs = [];
    try {
      if (rt.ats.includes('feishu')) {
        rawJobs = await scrapeFeishuSite(page, rt.careersUrl);
      }
    } catch (e) {
      console.log(`· ${rt.name} (${rt.ats}) 失败: ${e.message}`);
    } finally {
      await ctx.close();
    }

    const overseas = [];
    for (const j of rawJobs) {
      const geo = classifyJobLocation({ location: j.location, title: j.title });
      if (!geo.isOverseas) continue;
      overseas.push({
        ...j,
        geoClass: geo.geoClass,
        jobTier: geo.tier,
        jobTierLabel: geo.tierLabel,
        countries: geo.countries,
        focusRegions: geo.focusRegions,
        lastSeenAt: new Date().toISOString(),
      });
    }

    existing.companies[rt.id] = {
      companyId: rt.id,
      companyName: c?.name || rt.name,
      domain: rt.domain,
      tier: c?.tier || 'P1',
      ats: rt.ats,
      polledAt: new Date().toISOString(),
      totalScanned: rawJobs.length,
      overseasCount: overseas.length,
      jobs: overseas,
    };
    totalOverseas += overseas.length;
    console.log(`· ${rt.name} (${rt.ats}): 扫到 ${rawJobs.length} 岗 -> 海外 ${overseas.length} 岗`);
  }
} finally {
  await browser.close();
  existing.updatedAt = new Date().toISOString();
  fs.writeFileSync(OUT_PATH, JSON.stringify(existing, null, 2));
}

console.log(`完成，累计国产 ATS 海外岗: ${totalOverseas} -> ${path.relative(root, OUT_PATH)}`);
