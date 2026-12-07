/**
 * 各 ATS 的「在招职位」拉取 + 归一。
 *
 * 设计：每个厂商拆成
 *   normalizeXxx(raw)   纯函数，方便单测（不联网）
 *   fetchXxx(board)     发请求 + 调 normalize
 * 统一职位结构：{ id, title, location, department, url, updatedAt, postedLabel }
 *
 * 只用公开接口（不需要 API key）：
 *   Greenhouse / Lever / Ashby / SmartRecruiters / Workable / Recruitee
 *   Personio / Breezy / Workday / HTML 启发式
 */

import { request, requestJson, sleep } from '../http.mjs';

const clean = (s) => {
  if (s == null) return null;
  const v = String(s).replace(/\s+/g, ' ').trim();
  return v || null;
};

const loc = (...parts) => clean(parts.filter(Boolean).join(', '));

const dateOnly = (v) => clean(v);

/** 每页最多翻多少次，防止异常分页把对方打爆 */
const PAGE_CAP = 20;

// ---------------------------------------------------------------- Greenhouse
export function normalizeGreenhouse(data) {
  return (data?.jobs || []).map((j) => ({
    id: String(j.id),
    title: clean(j.title),
    location: clean(j.location?.name),
    department: clean(j.departments?.[0]?.name),
    url: j.absolute_url || null,
    updatedAt: j.updated_at || null,
    postedLabel: null,
  }));
}

async function fetchGreenhouse(board) {
  const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board.token)}/jobs?content=false`;
  return normalizeGreenhouse(await requestJson(url, { timeout: 30000, maxBytes: 8 * 1024 * 1024, retries: 1 }));
}

// ---------------------------------------------------------------------- Lever
export function normalizeLever(data) {
  const list = Array.isArray(data) ? data : data?.postings || [];
  return list.map((p) => ({
    id: String(p.id),
    title: clean(p.text),
    location: clean(p.categories?.location),
    department: clean(p.categories?.department),
    url: p.hostedUrl || null,
    updatedAt: p.createdAt ? new Date(p.createdAt).toISOString() : null,
    postedLabel: null,
  }));
}

async function fetchLever(board) {
  const url = `https://api.lever.co/v0/postings/${encodeURIComponent(board.token)}?mode=json`;
  return normalizeLever(await requestJson(url, { timeout: 60000, maxBytes: 8 * 1024 * 1024, retries: 0 }));
}

// ---------------------------------------------------------------------- Ashby
export function normalizeAshby(data) {
  return (data?.jobs || []).map((j) => ({
    id: String(j.id),
    title: clean(j.title),
    location: clean(j.location),
    department: clean(j.department),
    url: j.jobUrl || null,
    updatedAt: j.publishedAt || j.updatedAt || null,
    postedLabel: null,
  }));
}

async function fetchAshby(board) {
  const url = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board.token)}`;
  // Ashby 的 job-board 响应常有 3MB+，给更长超时，避免误判超时后重试
  return normalizeAshby(await requestJson(url, { timeout: 60000, maxBytes: 15 * 1024 * 1024, retries: 0 }));
}

// ------------------------------------------------------------ SmartRecruiters
export function normalizeSmartRecruiters(data, token) {
  return (data?.content || []).map((p) => ({
    id: String(p.id),
    title: clean(p.name),
    location: loc(p.location?.city, p.location?.country),
    department: clean(p.department?.label),
    url: token ? `https://jobs.smartrecruiters.com/${token}/${p.id}` : null,
    updatedAt: p.releasedDate || null,
    postedLabel: null,
  }));
}

async function fetchSmartRecruiters(board) {
  const base = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(board.token)}/postings`;
  const out = [];
  let offset = 0;
  for (let page = 0; page < PAGE_CAP; page++) {
    const data = await requestJson(`${base}?limit=100&offset=${offset}`);
    const rows = data?.content || [];
    out.push(...normalizeSmartRecruiters(data, board.token));
    const total = Number(data?.totalFound || 0);
    offset += rows.length;
    if (!rows.length || offset >= total) break;
    await sleep(250);
  }
  return out;
}

// ------------------------------------------------------------------- Workable
export function normalizeWorkable(data) {
  return (data?.jobs || []).map((j) => ({
    id: String(j.shortcode || j.id || j.url),
    title: clean(j.title),
    location: loc(j.location?.city, j.location?.region, j.location?.country),
    department: clean(j.department),
    url: j.url || j.shortlink || null,
    updatedAt: null,
    postedLabel: dateOnly(j.published_on),
  }));
}

async function fetchWorkable(board) {
  const url = `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(board.token)}?details=true`;
  return normalizeWorkable(await requestJson(url));
}

// ------------------------------------------------------------------ Recruitee
export function normalizeRecruitee(data) {
  return (data?.offers || []).map((o) => ({
    id: String(o.id),
    title: clean(o.title),
    location: loc(o.city || o.location, o.country_code),
    department: clean(o.department),
    url: o.careers_url || null,
    updatedAt: o.created_at || null,
    postedLabel: null,
  }));
}

async function fetchRecruitee(board) {
  const url = `https://${board.token}.recruitee.com/api/offers/`;
  return normalizeRecruitee(await requestJson(url));
}

// ------------------------------------------------------------------- Personio
function xmlText(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
  if (!m) return null;
  return clean(
    m[1]
      .replace(/<[^>]+>/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'"),
  );
}

export function normalizePersonio(xml, token) {
  const tld = /\.de\b/.test(token) ? 'de' : 'com';
  const blocks = String(xml || '').match(/<position>[\s\S]*?<\/position>/gi) || [];
  return blocks.map((b) => {
    const id = xmlText(b, 'id');
    return {
      id: String(id),
      title: xmlText(b, 'name'),
      location: xmlText(b, 'office'),
      department: xmlText(b, 'department'),
      url: id ? `https://${token.replace(/\.(de|com)$/, '')}.jobs.personio.${tld}/job/${id}` : null,
      updatedAt: null,
      postedLabel: null,
    };
  });
}

async function fetchPersonio(board) {
  const tld = board.boardUrl?.includes('.de') ? 'de' : 'com';
  const url = `https://${board.token}.jobs.personio.${tld}/xml`;
  const { text } = await request(url);
  return normalizePersonio(text, `${board.token}.${tld}`);
}

// --------------------------------------------------------------------- Breezy
export function normalizeBreezy(data) {
  const list = Array.isArray(data) ? data : [];
  return list.map((j) => ({
    id: String(j._id || j.id || j.url),
    title: clean(j.name || j.title),
    location: clean(j.location?.name || j.location),
    department: clean(j.department),
    url: j.url || null,
    updatedAt: null,
    postedLabel: null,
  }));
}

async function fetchBreezy(board) {
  const url = `https://${board.token}.breezy.hr/json`;
  return normalizeBreezy(await requestJson(url));
}

// -------------------------------------------------------------------- Workday
export function normalizeWorkday(data, { host, site } = {}) {
  return (data?.jobPostings || []).map((p) => {
    const path = p.externalPath || '';
    return {
      id: path || p.title,
      title: clean(p.title),
      location: clean(p.locationsText),
      department: null,
      url: path && host && site ? `https://${host}/en-US/${site}${path}` : null,
      updatedAt: null,
      postedLabel: clean(p.postedOn),
    };
  });
}

async function fetchWorkday(board) {
  const host = board.host || `${board.token.split('/')[0]}.wd1.myworkdayjobs.com`;
  const [tenant, site] = board.token.split('/');
  if (!tenant || !site) throw new Error(`Workday token 需要 tenant/site，当前是 ${board.token}`);
  const url = `https://${host}/wday/cxs/${tenant}/${encodeURIComponent(site)}/jobs`;

  const out = [];
  const limit = 20;
  for (let page = 0; page < PAGE_CAP; page++) {
    // Workday 对非浏览器请求较敏感：最多 2 次，且不并发
    const data = await requestJson(url, {
      method: 'POST',
      retries: 1,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        origin: `https://${host}`,
        referer: `https://${host}/${site}`,
      },
      body: JSON.stringify({ appliedFacets: {}, limit, offset: page * limit, searchText: '' }),
    });
    const rows = data?.jobPostings || [];
    out.push(...normalizeWorkday(data, { host, site }));
    const total = Number(data?.total || 0);
    if (!rows.length || (page + 1) * limit >= total) break;
    await sleep(600);
  }
  return out;
}

// ------------------------------------------------------------- HTML 启发式
export function normalizeHtml(html, baseUrl) {
  const anchors = String(html || '').matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi);
  let base;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }
  const found = new Map();
  for (const [, href, inner] of anchors) {
    let abs;
    try {
      abs = new URL(href, base);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(abs.protocol)) continue;
    if (!/(job|jobs|position|vacanc|career|stelle|offre|empleo|stellen|opening)/i.test(abs.pathname)) continue;
    const title = clean(
      inner.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&'),
    );
    if (!title || title.length > 140 || found.has(abs.href)) continue;
    found.set(abs.href, {
      id: abs.href,
      title,
      location: null,
      department: null,
      url: abs.href,
      updatedAt: null,
      postedLabel: null,
    });
  }
  return [...found.values()];
}

async function fetchHtml(board) {
  if (!board.boardUrl) throw new Error('html board 缺少 boardUrl');
  const { text } = await request(board.boardUrl);
  return normalizeHtml(text, board.boardUrl);
}

const FETCHERS = {
  greenhouse: fetchGreenhouse,
  lever: fetchLever,
  ashby: fetchAshby,
  smartrecruiters: fetchSmartRecruiters,
  workable: fetchWorkable,
  recruitee: fetchRecruitee,
  personio: fetchPersonio,
  breezy: fetchBreezy,
  workday: fetchWorkday,
  html: fetchHtml,
};

/**
 * 拉一个 board 当前所有在招职位（已归一、去重）。
 * @param {{ats:string, token:string, boardUrl?:string, host?:string}} board
 */
export async function fetchBoardJobs(board) {
  const fn = FETCHERS[board.ats];
  if (!fn) throw new Error(`暂不支持的 ATS: ${board.ats}`);

  const rows = await fn(board);
  const dedup = new Map();
  for (const r of rows) {
    if (!r?.title) continue;
    const id = String(r.id || r.url || r.title);
    dedup.set(id, {
      id,
      title: r.title,
      location: r.location || null,
      department: r.department || null,
      url: r.url || null,
      updatedAt: r.updatedAt || null,
      postedLabel: r.postedLabel || null,
    });
  }
  return [...dedup.values()];
}