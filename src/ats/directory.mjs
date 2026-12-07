/**
 * 第三方 ATS 地址目录（LastRound AI）→ 我们的 board 种子。
 *
 * 数据：https://github.com/fyrosofttech/lastroundai-hiring-data/tree/main/ats-directory
 * 许可：CC BY 4.0（需署名 LastRound AI + 来源链接）
 * 字段：ats_vendor / company_name / board_slug / last_crawled
 *
 * 只覆盖 Greenhouse / Lever / Ashby；没有 Workday / SmartRecruiters / Taleo。
 */
import fs from 'node:fs';
import path from 'node:path';

export const DIRECTORY = {
  repo: 'https://github.com/fyrosofttech/lastroundai-hiring-data',
  dir: 'https://github.com/fyrosofttech/lastroundai-hiring-data/tree/main/ats-directory',
  file: 'lastroundai-ats-company-directory-2026-08.csv',
  api: 'https://api.github.com/repos/fyrosofttech/lastroundai-hiring-data/contents/ats-directory/lastroundai-ats-company-directory-2026-08.csv',
  license: 'CC BY 4.0',
  doi: '10.6084/m9.figshare.33154145',
};

/** 极简 CSV 解析（支持引号、转义引号、CRLF、BOM） */
export function parseCsv(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (c !== '\r') {
      field += c;
    }
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }

  const header = (rows.shift() || []).map((h) => h.trim());
  return rows
    .filter((r) => r.length === header.length)
    .map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] || '').trim()])));
}

/** 读本地 CSV；没有就通过 GitHub API 拉一次并缓存 */
export async function loadDirectory({ csvPath, cacheFile } = {}) {
  if (csvPath) {
    return parseCsv(fs.readFileSync(csvPath, 'utf8'));
  }
  if (cacheFile && fs.existsSync(cacheFile)) {
    return parseCsv(fs.readFileSync(cacheFile, 'utf8'));
  }

  const res = await fetch(DIRECTORY.api, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'kerui' },
  });
  if (!res.ok) throw new Error(`拉取 ATS 目录失败: HTTP ${res.status}`);
  const json = await res.json();
  const text = Buffer.from(json.content, 'base64').toString('utf8');
  if (cacheFile) {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, text);
  }
  return parseCsv(text);
}

// ---------------------------------------------------------------- 抽样

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(list, rng) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * 按 vendor 分层抽样，并给前 active 个（同样分层）标 active，其余 paused。
 * 结果可复现：同一个 seed 得到同一批。
 */
export function sampleDirectory(rows, { total = 500, active = 100, seed = 42 } = {}) {
  const clean = rows.filter(
    (r) => r.ats_vendor && r.board_slug && r.company_name && ['greenhouse', 'lever', 'ashby'].includes(r.ats_vendor),
  );
  const rng = mulberry32(seed);

  const groups = new Map();
  for (const r of clean) {
    if (!groups.has(r.ats_vendor)) groups.set(r.ats_vendor, []);
    groups.get(r.ats_vendor).push(r);
  }

  const vendors = [...groups.keys()];
  const picked = [];
  for (const v of vendors) {
    const list = groups.get(v);
    const n = Math.max(1, Math.round((total * list.length) / clean.length));
    picked.push(...shuffle(list, rng).slice(0, n).map((r) => ({ ...r, _vendor: v })));
  }
  // 四舍五入可能多/少几条，按总量裁剪
  const sampled = shuffle(picked, rng).slice(0, Math.min(total, picked.length));

  // active 也按 vendor 分层，保证三家都有覆盖
  const activeBudget = new Map();
  const totalSampled = sampled.length;
  let assigned = 0;
  for (const v of vendors) {
    const n = Math.max(1, Math.round((active * sampled.filter((r) => r._vendor === v).length) / totalSampled));
    activeBudget.set(v, n);
    assigned += n;
  }
  // 修正 active 总数
  while (assigned > active) {
    const v = [...activeBudget.keys()].sort((a, b) => activeBudget.get(b) - activeBudget.get(a))[0];
    if (activeBudget.get(v) > 1) {
      activeBudget.set(v, activeBudget.get(v) - 1);
      assigned--;
    } else break;
  }

  const activeKeys = new Set();
  for (const v of vendors) {
    let budget = activeBudget.get(v) || 0;
    for (const r of sampled) {
      if (budget <= 0) break;
      if (r._vendor === v && !activeKeys.has(`${r.ats_vendor}:${r.board_slug}`)) {
        activeKeys.add(`${r.ats_vendor}:${r.board_slug}`);
        budget--;
      }
    }
  }

  return sampled.map(({ _vendor, ...r }) => ({
    ...r,
    status: activeKeys.has(`${r.ats_vendor}:${r.board_slug}`) ? 'active' : 'paused',
  }));
}

// ---------------------------------------------------------------- 转 board

export function boardUrlFor(ats, slug) {
  if (ats === 'greenhouse') return `https://job-boards.greenhouse.io/${slug}`;
  if (ats === 'lever') return `https://jobs.lever.co/${slug}`;
  if (ats === 'ashby') return `https://jobs.ashbyhq.com/${slug}`;
  return null;
}

/** 目录行 → board 记录（key = ats:slug） */
export function rowsToBoards(rows, { now = new Date().toISOString() } = {}) {
  return rows.map((r) => ({
    key: `${r.ats_vendor}:${r.board_slug}`,
    ats: r.ats_vendor,
    token: r.board_slug,
    company: r.company_name,
    boardUrl: boardUrlFor(r.ats_vendor, r.board_slug),
    status: r.status || 'paused',
    source: 'lastroundai',
    sourceUrl: DIRECTORY.dir,
    license: DIRECTORY.license,
    lastCrawled: r.last_crawled || null,
    addedAt: now,
  }));
}

/** 合并已有 boards：已有记录保留 status / addedAt，只补来源字段 */
export function mergeBoards(existing, incoming) {
  const byKey = new Map(existing.map((b) => [b.key, b]));
  const added = [];
  const skipped = [];

  for (const b of incoming) {
    const prev = byKey.get(b.key);
    if (prev) {
      skipped.push(b.key);
      byKey.set(b.key, {
        ...prev,
        company: b.company || prev.company,
        boardUrl: prev.boardUrl || b.boardUrl,
        source: prev.source || b.source,
        sourceUrl: prev.sourceUrl || b.sourceUrl,
        license: prev.license || b.license,
        lastCrawled: b.lastCrawled || prev.lastCrawled,
      });
    } else {
      byKey.set(b.key, b);
      added.push(b.key);
    }
  }

  return { boards: [...byKey.values()], added, skipped };
}