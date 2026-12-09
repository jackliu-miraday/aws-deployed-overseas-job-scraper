#!/usr/bin/env node
/**
 * 汇总 LinkedIn + ATS 快照中的海外在招岗位，输出业务最小交付四元组 CSV：
 *   {公司标准名, 主根域名, 在招岗位名称, 海外办公地点, 可点击核验的职位链接, ...}
 *
 *   node bin/export-leads.mjs
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyJobLocation } from '../src/geo/classify-location.mjs';
import { loadBoards, loadSnapshot } from '../src/store.mjs';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function csvCell(v) {
  const s = String(v ?? '').replace(/\r?\n/g, ' ');
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function formatWorkplaceType(wt) {
  const s = String(wt || '');
  if (s.endsWith(':1') || /onsite/i.test(s)) return '现场办公(On-site)';
  if (s.endsWith(':2') || /remote/i.test(s)) return '远程(Remote)';
  if (s.endsWith(':3') || /hybrid/i.test(s)) return '混合办公(Hybrid)';
  return '';
}

function formatApplyMode(j) {
  if (j.easyApply === true) return 'LinkedIn EasyApply';
  if (j.atsLabel) return `外链(${j.atsLabel})`;
  if (j.ats && j.ats !== 'html') return `外链(${j.ats})`;
  if (j.applyUrl) return '外链(官网/ATS)';
  return '';
}

const ATS_DISPLAY = {
  workday: 'Workday',
  greenhouse: 'Greenhouse',
  lever: 'Lever',
  ashby: 'Ashby',
  smartrecruiters: 'SmartRecruiters',
  workable: 'Workable',
  recruitee: 'Recruitee',
  personio: 'Personio',
  breezy: 'Breezy',
  feishu: '飞书招聘',
  moka: 'Moka',
  html: '企业官网',
  aggregator: '第三方聚合',
};

function formatChannelLabel(raw) {
  if (raw.startsWith('LinkedIn->')) {
    const sub = raw.slice('LinkedIn->'.length);
    return `LinkedIn (${ATS_DISPLAY[sub] || sub})`;
  }
  if (raw.startsWith('ATS:')) {
    const sub = raw.slice('ATS:'.length);
    return `企业官网 (${ATS_DISPLAY[sub] || sub})`;
  }
  return raw;
}

export function exportLeads(root = defaultRoot, { quiet = false } = {}) {
  const MASTER_PATH = path.join(root, 'data', 'companies', 'master.json');
  const ROUTING_PATH = path.join(root, 'data', 'companies', 'routing.json');
  const LI_JOBS_PATH = path.join(root, 'data', 'linkedin-jobs.json');
  const CN_ATS_JOBS_PATH = path.join(root, 'data', 'cn-ats-jobs.json');
  const INDEED_JOBS_PATH = path.join(root, 'data', 'indeed-jobs.json');
  const JOBSTREET_JOBS_PATH = path.join(root, 'data', 'jobstreet-jobs.json');
  const OUT_REPORTS_DIR = path.join(root, 'data', 'reports');
  fs.mkdirSync(OUT_REPORTS_DIR, { recursive: true });
  const OUT_JOBS_CSV = path.join(OUT_REPORTS_DIR, '海外在招岗位线索_中间表.csv');
  const OUT_COMPANIES_CSV = path.join(OUT_REPORTS_DIR, '海外在招企业汇总_中间表.csv');

  const master = JSON.parse(fs.readFileSync(MASTER_PATH, 'utf8'));
  const routing = JSON.parse(fs.readFileSync(ROUTING_PATH, 'utf8'));
  const liStore = fs.existsSync(LI_JOBS_PATH)
    ? JSON.parse(fs.readFileSync(LI_JOBS_PATH, 'utf8'))
    : { companies: {} };
  const cnAtsStore = fs.existsSync(CN_ATS_JOBS_PATH)
    ? JSON.parse(fs.readFileSync(CN_ATS_JOBS_PATH, 'utf8'))
    : { companies: {} };
  const indeedStore = fs.existsSync(INDEED_JOBS_PATH)
    ? JSON.parse(fs.readFileSync(INDEED_JOBS_PATH, 'utf8'))
    : { companies: {} };
  const jobstreetStore = fs.existsSync(JOBSTREET_JOBS_PATH)
    ? JSON.parse(fs.readFileSync(JOBSTREET_JOBS_PATH, 'utf8'))
    : { companies: {} };

  const companyById = new Map(master.companies.map((c) => [c.id, c]));
  const companyByBoardKey = new Map();
  for (const rt of Object.values(routing.companies)) {
    if (rt.boardKey) companyByBoardKey.set(rt.boardKey, companyById.get(rt.id));
  }

  const jobRows = [];
  const seenJobKey = new Set();

  // 1. From LinkedIn company-targeted store
  for (const entry of Object.values(liStore.companies || {})) {
    const c = companyById.get(entry.companyId);
    if (!c) continue;
    for (const j of entry.jobs || []) {
      const geo = classifyJobLocation({ location: j.location, title: j.title });
      if (!geo.isOverseas) continue;
      const verifyUrl = j.applyUrl || j.linkedinJobUrl || '';
      const channel = formatChannelLabel(j.ats ? `LinkedIn->${j.ats}` : 'LinkedIn');
      const dedup = `LinkedIn::${c.id}::${j.title}::${j.location}`;
      if (seenJobKey.has(dedup)) continue;
      seenJobKey.add(dedup);
      jobRows.push({
        companyId: c.id,
        companyName: c.name,
        domain: c.domain,
        industry: c.industry || '',
        employees: c.employees || '',
        hq: c.hq || '',
        parentGroup: c.parentGroupName || '',
        title: j.title,
        location: j.location || '',
        verifyUrl,
        linkedinUrl: j.linkedinJobUrl || (j.jobId ? `https://www.linkedin.com/jobs/view/${j.jobId}` : ''),
        jobTier: geo.tierLabel,
        countries: geo.countries.join('; '),
        focusRegions: geo.focusRegions.join('; '),
        workplace: formatWorkplaceType(j.workplaceType),
        employmentType: j.employmentType || '',
        postedAt: j.postedAt || j.listedAt || j.postedLabel || '',
        expireAt: j.expireAt || '',
        channel,
        lastSeenAt: j.lastSeenAt || entry.polledAt || '',
      });
    }
  }

  // 2. From monitored ATS board snapshots
  for (const b of loadBoards(root)) {
    const snap = loadSnapshot(root, b.key);
    if (!snap?.jobs?.length) continue;
    const c = companyByBoardKey.get(b.key);
    for (const j of snap.jobs) {
      const geo = classifyJobLocation({ location: j.location, title: j.title });
      if (!geo.isOverseas) continue;
      const cid = c?.id || b.key;
      const channel = formatChannelLabel(`ATS:${b.ats}`);
      const dedup = `ATS:${b.ats}::${cid}::${j.title}::${j.location}`;
      if (seenJobKey.has(dedup)) continue;
      seenJobKey.add(dedup);
      jobRows.push({
        companyId: cid,
        companyName: c?.name || b.company || b.token,
        domain: c?.domain || '',
        industry: c?.industry || '',
        employees: c?.employees || '',
        hq: c?.hq || '',
        parentGroup: c?.parentGroupName || '',
        title: j.title,
        location: j.location || '',
        verifyUrl: j.url || b.boardUrl || '',
        linkedinUrl: '',
        jobTier: geo.tierLabel,
        countries: geo.countries.join('; '),
        focusRegions: geo.focusRegions.join('; '),
        workplace: '',
        employmentType: '',
        postedAt: j.updatedAt || j.postedLabel || '',
        expireAt: '',
        channel,
        lastSeenAt: snap.fetchedAt || '',
      });
    }
  }

  // 3. From CN ATS (Feishu/Moka)
  for (const entry of Object.values(cnAtsStore.companies || {})) {
    const c = companyById.get(entry.companyId);
    if (!c) continue;
    for (const j of entry.jobs || []) {
      const geo = classifyJobLocation({ location: j.location, title: j.title });
      if (!geo.isOverseas) continue;
      const channel = formatChannelLabel(`ATS:${j.ats || entry.ats}`);
      const dedup = `${channel}::${c.id}::${j.title}::${j.location}`;
      if (seenJobKey.has(dedup)) continue;
      seenJobKey.add(dedup);
      jobRows.push({
        companyId: c.id,
        companyName: c.name,
        domain: c.domain,
        industry: c.industry || '',
        employees: c.employees || '',
        hq: c.hq || '',
        parentGroup: c.parentGroupName || '',
        title: j.title,
        location: j.location || '',
        verifyUrl: j.url || '',
        linkedinUrl: '',
        jobTier: geo.tierLabel,
        countries: geo.countries.join('; '),
        focusRegions: geo.focusRegions.join('; '),
        workplace: '',
        employmentType: '',
        postedAt: '',
        expireAt: '',
        channel,
        lastSeenAt: j.lastSeenAt || entry.polledAt || '',
      });
    }
  }

  // 4. From Indeed GraphQL
  for (const entry of Object.values(indeedStore.companies || {})) {
    const c = companyById.get(entry.companyId);
    if (!c) continue;
    for (const j of entry.jobs || []) {
      const geo = classifyJobLocation({ location: j.location, title: j.title });
      if (!geo.isOverseas) continue;
      const dedup = `Indeed::${c.id}::${j.title}::${j.location}`;
      if (seenJobKey.has(dedup)) continue;
      seenJobKey.add(dedup);
      const attrs = (j.attributes || []).join(' ');
      jobRows.push({
        companyId: c.id,
        companyName: c.name,
        domain: c.domain,
        industry: c.industry || '',
        employees: c.employees || '',
        hq: c.hq || '',
        parentGroup: c.parentGroupName || '',
        title: j.title,
        location: j.location || '',
        verifyUrl: j.url || '',
        linkedinUrl: '',
        jobTier: geo.tierLabel,
        countries: geo.countries.join('; '),
        focusRegions: geo.focusRegions.join('; '),
        workplace: /remote/i.test(attrs) ? '远程(Remote)' : /hybrid/i.test(attrs) ? '混合办公(Hybrid)' : '',
        employmentType: /full-time/i.test(attrs) ? 'Full-time' : /part-time/i.test(attrs) ? 'Part-time' : '',
        postedAt: j.postedAt || '',
        expireAt: '',
        channel: 'Indeed',
        lastSeenAt: j.lastSeenAt || entry.polledAt || '',
      });
    }
  }

  // 5. From JobStreet
  for (const entry of Object.values(jobstreetStore.companies || {})) {
    const c = companyById.get(entry.companyId);
    if (!c) continue;
    for (const j of entry.jobs || []) {
      const geo = classifyJobLocation({ location: j.location, title: j.title });
      if (!geo.isOverseas) continue;
      const dedup = `JobStreet::${c.id}::${j.title}::${j.location}`;
      if (seenJobKey.has(dedup)) continue;
      seenJobKey.add(dedup);
      jobRows.push({
        companyId: c.id,
        companyName: c.name,
        domain: c.domain,
        industry: c.industry || '',
        employees: c.employees || '',
        hq: c.hq || '',
        parentGroup: c.parentGroupName || '',
        title: j.title,
        location: j.location || '',
        verifyUrl: j.url || '',
        linkedinUrl: '',
        jobTier: geo.tierLabel,
        countries: geo.countries.join('; '),
        focusRegions: geo.focusRegions.join('; '),
        workplace: '',
        employmentType: '',
        postedAt: j.postedAt || '',
        expireAt: '',
        channel: 'JobStreet',
        lastSeenAt: j.lastSeenAt || entry.polledAt || '',
      });
    }
  }

  const byComp = new Map();
  for (const r of jobRows) {
    if (!byComp.has(r.companyId)) {
      byComp.set(r.companyId, {
        companyId: r.companyId,
        companyName: r.companyName,
        domain: r.domain,
        count: 0,
        countries: new Set(),
        regions: new Set(),
        channels: new Set(),
        lastSeenAt: r.lastSeenAt,
        sampleJobUrl: r.verifyUrl,
      });
    }
    const agg = byComp.get(r.companyId);
    agg.count++;
    for (const cc of r.countries.split('; ').filter(Boolean)) agg.countries.add(cc);
    for (const rg of r.focusRegions.split('; ').filter(Boolean)) agg.regions.add(rg);
    agg.channels.add(r.channel);
    if (r.lastSeenAt > agg.lastSeenAt) agg.lastSeenAt = r.lastSeenAt;
  }

  // 按企业聚合排序（在招岗数降序 -> 公司标准名 -> 企业ID -> 岗位名称 -> 采集渠道）
  jobRows.sort((a, b) => {
    const cntDiff = (byComp.get(b.companyId)?.count || 0) - (byComp.get(a.companyId)?.count || 0);
    if (cntDiff !== 0) return cntDiff;
    const nameDiff = a.companyName.localeCompare(b.companyName);
    if (nameDiff !== 0) return nameDiff;
    const idDiff = a.companyId.localeCompare(b.companyId);
    if (idDiff !== 0) return idDiff;
    const titleDiff = a.title.localeCompare(b.title);
    if (titleDiff !== 0) return titleDiff;
    return a.channel.localeCompare(b.channel);
  });

  const jobHeader = [
    '企业ID', '公司标准名', '主根域名', '行业分类', '采集渠道', '员工规模', '企业总部', '所属母集团',
    '在招岗位名称', '海外办公地点', '可点击核验职位链接', 'LinkedIn职位链接', '岗位分级', '国家码', '重点区域',
    '办公模式', '雇佣类型', '发布时间', '有效期至', '最近存活时间',
  ];
  const jobCsv = [
    '\uFEFF' + jobHeader.join(','),
    ...jobRows.map((r) =>
      [
        r.companyId, r.companyName, r.domain, r.industry, r.channel, r.employees, r.hq, r.parentGroup,
        r.title, r.location, r.verifyUrl, r.linkedinUrl, r.jobTier, r.countries, r.focusRegions,
        r.workplace, r.employmentType, r.postedAt, r.expireAt, r.lastSeenAt,
      ].map(csvCell).join(','),
    ),
  ].join('\n');
  fs.writeFileSync(OUT_JOBS_CSV, jobCsv, 'utf8');

  const compHeader = [
    '企业ID', '公司标准名', '主根域名', '在招海外岗数量',
    '覆盖国家汇总', '重点区域汇总', '采集渠道', '最近存活时间', '示例核验职位链接',
  ];
  const compRows = [...byComp.values()].sort((a, b) => b.count - a.count);
  const compCsv = [
    '\uFEFF' + compHeader.join(','),
    ...compRows.map((a) =>
      [
        a.companyId, a.companyName, a.domain, a.count,
        [...a.countries].join('; '), [...a.regions].join('; '),
        [...a.channels].join('; '), a.lastSeenAt, a.sampleJobUrl,
      ].map(csvCell).join(','),
    ),
  ].join('\n');
  fs.writeFileSync(OUT_COMPANIES_CSV, compCsv, 'utf8');

  execFileSync('python3', [path.join(root, 'scripts', 'export_xlsx.py')], {
    cwd: root,
    stdio: quiet ? 'ignore' : 'inherit',
  });

  if (!quiet) {
    console.log(`导出海外岗位明细: ${jobRows.length} 条 -> ${path.relative(root, OUT_JOBS_CSV)}`);
    console.log(`导出海外在招企业: ${compRows.length} 家 -> ${path.relative(root, OUT_COMPANIES_CSV)}`);
  }
  return { jobsCount: jobRows.length, companiesCount: compRows.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  exportLeads();
}
