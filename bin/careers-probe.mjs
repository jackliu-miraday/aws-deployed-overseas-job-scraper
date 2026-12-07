#!/usr/bin/env node
/**
 * 官网招聘页探测器（先跑小样本）
 *
 *   node bin/careers-probe.mjs --domains=mi.com,transsion.com,dji.com
 *   node bin/careers-probe.mjs --csv=data/companies/apollo-clean.csv --limit=5
 *
 * 输出：data/careers/probe-<timestamp>.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'rebrowser-playwright';
import { parseArgs, num } from '../src/args.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { flags } = parseArgs();

const ATS = [
  ['greenhouse', /greenhouse\.io/i],
  ['lever', /lever\.co/i],
  ['ashby', /ashbyhq\.com/i],
  ['workday', /myworkdayjobs\.com|workday\.com/i],
  ['smartrecruiters', /smartrecruiters\.com/i],
  ['teamtailor', /teamtailor\.com/i],
  ['icims', /icims\.com/i],
  ['moka', /mokahr\.com/i],
  ['beisen', /beisen\.com|italent/i],
  ['dayee', /dayee\.com/i],
  ['feishu', /feishu\.cn|jobs\.feishu/i],
];
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

function parseCsvSimple(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/).filter(Boolean);
  const head = lines.shift().split(',');
  return lines.map((line) => {
    const cells = line.split(',');
    return Object.fromEntries(head.map((h, i) => [h, (cells[i] || '').replace(/^"|"$/g, '')]));
  });
}

let targets = [];
if (flags.domains) {
  targets = String(flags.domains)
    .split(',')
    .map((d) => ({ name: d.trim(), domain: d.trim() }))
    .filter((x) => x.domain);
} else {
  const file = path.resolve(root, String(flags.csv || 'data/companies/apollo-clean.csv'));
  const rows = parseCsvSimple(file).filter((r) => r['域名'] && r['疑似学校'] !== 'Y');
  targets = rows.slice(0, num(flags.limit, 5)).map((r) => ({ name: r['公司名'], domain: r['域名'] }));
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];

for (const t of targets) {
  const ctx = await browser.newContext({ locale: 'zh-CN', userAgent: UA });
  const page = await ctx.newPage();
  const ats = new Set();
  const json = [];
  const watch = (p, a, j) => {
    p.on('request', (r) => {
      const u = r.url();
      for (const [n, re] of ATS) if (re.test(u)) a.add(n);
    });
    p.on('response', async (r) => {
      const ct = r.headers()['content-type'] || '';
      if (!ct.includes('json')) return;
      try {
        const text = await r.text();
        if (text.length > 2_000_000) return;
        if (!/"(position|job|title|location|list|data|total)"/i.test(text)) return;
        if (j.length < 3) j.push({ url: r.url().slice(0, 180), len: text.length });
      } catch {}
    });
  };
  watch(page, ats, json);

  const res = { company: t.name, domain: t.domain, home: null, pages: [], ats: [], json: [] };
  try {
    const r = await page.goto(`https://${t.domain}`, { waitUntil: 'domcontentloaded', timeout: 25000 });
    await page.waitForTimeout(1200);
    res.home = { status: r?.status(), url: page.url(), title: await page.title() };
    const links = await page.evaluate(() =>
      [...document.querySelectorAll('a[href]')]
        .map((a) => ({ href: a.href, text: (a.textContent || '').trim().slice(0, 40) }))
        .filter((x) => /career|job|join|recruit|zhaopin|hr|人才|招聘/i.test(`${x.href} ${x.text}`)),
    );
    res.links = links.slice(0, 10);
  } catch (e) {
    res.home = { error: e.message.slice(0, 100) };
  }

  const cands = [...new Set((res.links || []).map((l) => l.href))].slice(0, 3);
  if (!cands.length) cands.push(`https://${t.domain}/careers`, `https://${t.domain}/jobs`);

  for (const u of cands) {
    const p2 = await ctx.newPage();
    const a2 = new Set();
    const j2 = [];
    watch(p2, a2, j2);
    try {
      const r = await p2.goto(u, { waitUntil: 'domcontentloaded', timeout: 25000 });
      await p2.waitForTimeout(2200);
      res.pages.push({ url: u, status: r?.status(), final: p2.url(), title: await p2.title(), ats: [...a2], json: j2 });
    } catch (e) {
      res.pages.push({ url: u, error: e.message.slice(0, 80), ats: [...a2] });
    }
    await p2.close();
  }

  res.ats = [...ats];
  res.json = json;
  results.push(res);
  console.log(`· ${t.name} (${t.domain}) home=${res.home?.status || res.home?.error}`);
  for (const p of res.pages) console.log(`   ${p.final || p.url} ${p.status || p.error} ats=${(p.ats || []).join(',') || '-'} json=${(p.json || []).length}`);
  await ctx.close();
}

await browser.close();
const out = path.join(root, 'data', 'careers', `probe-${Date.now()}.json`);
fs.writeFileSync(out, JSON.stringify(results, null, 2));
console.log(`\n写出 ${out}`);
