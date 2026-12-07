/**
 * LinkedIn 数据接口（不点卡片、不读详情面板）：
 *
 *   搜索列表  GET /jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=&location=&start=
 *             → HTML 卡片片段，一次 10 条，免登录
 *   职位详情  GET /voyager/api/jobs/jobPostings/{id}
 *             → JSON，含 title / formattedLocation / applyMethod.companyApplyUrl
 *               / applicantTrackingSystem / jobState / description.text
 *
 * 两个请求都在页面上下文里用 fetch 发（同源、自动带 Cookie；Voyager 需要 csrf-token）。
 * 官方没有对外 API，这是页面自己在用的接口，低频使用。
 */
import { parseBoard } from '../ats/classify.mjs';

const GUEST = 'https://www.linkedin.com/jobs-guest/jobs/api';
/** 实测 guest 搜索每页 10 条（不是 25），start 按 10 递增 */
const PAGE_SIZE = 10;
const VOYAGER_ACCEPT = 'application/vnd.linkedin.normalized+json+2.1';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

export function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/gi, "'");
}

export function stripTags(s) {
  return decodeEntities(String(s || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 解析搜索列表 HTML 片段。
 * @returns {Array<{jobId:string,title:string,company:string,location:string,listedAt:string|null,url:string}>}
 */
export function parseJobCards(html) {
  const out = [];
  if (!html) return out;
  const chunks = html.split(/<li\b/i).slice(1);
  for (const chunk of chunks) {
    const jobId = chunk.match(/urn:li:jobPosting:(\d+)/)?.[1];
    if (!jobId) continue;

    const title =
      stripTags(chunk.match(/<h3[^>]*base-search-card__title[^>]*>([\s\S]*?)<\/h3>/i)?.[1] || '') ||
      stripTags(chunk.match(/<span[^>]*sr-only[^>]*>([\s\S]*?)<\/span>/i)?.[1] || '');

    const company = stripTags(
      chunk.match(/<h4[^>]*base-search-card__subtitle[^>]*>([\s\S]*?)<\/h4>/i)?.[1] || '',
    );
    const location = stripTags(
      chunk.match(/<span[^>]*job-search-card__location[^>]*>([\s\S]*?)<\/span>/i)?.[1] || '',
    );
    const listedAt = chunk.match(/<time[^>]*datetime="([^"]+)"/i)?.[1] || null;
    const rawHref = chunk.match(/<a[^>]*class="[^"]*base-card__full-link[^"]*"[^>]*href="([^"]+)"/i)?.[1] ||
      chunk.match(/href="(https:\/\/[^"]*\/jobs\/view\/[^"]+)"/i)?.[1] || '';
    const url = decodeEntities(rawHref);

    if (!title) continue;
    out.push({ jobId, title, company, location, listedAt, url });
  }
  return out;
}

/**
 * 搜索职位卡片（自动翻页，start 步长 25）。
 * @param {import('rebrowser-playwright').Page} page
 */
export async function searchJobCards(page, { keywords = '', location = '', companyId = '', limit = 25 } = {}) {
  const collected = [];
  const seen = new Set();
  let status = null;

  for (let start = 0; collected.length < limit; start += PAGE_SIZE) {
    const params = new URLSearchParams();
    if (keywords) params.set('keywords', keywords);
    if (location) params.set('location', location);
    if (companyId) {
      params.set('f_C', String(companyId));
      if (!location) params.set('geoId', '92000000');
    }
    params.set('start', String(start));
    const url = `${GUEST}/seeMoreJobPostings/search?${params.toString()}`;

    const res = await page.evaluate(async (u) => {
      const r = await fetch(u, { credentials: 'include' });
      return { status: r.status, text: await r.text() };
    }, url);

    status = res.status;
    if (res.status !== 200) {
      if (res.status === 429) throw new Error('LinkedIn 限流（429），稍后再试或降低频率');
      break;
    }

    const cards = parseJobCards(res.text);
    if (!cards.length) break;

    let added = 0;
    for (const c of cards) {
      if (seen.has(c.jobId)) continue;
      seen.add(c.jobId);
      collected.push(c);
      added++;
    }
    if (!added) break;
    if (collected.length >= limit) break;
    await sleep(rand(400, 900));
  }

  return { cards: collected.slice(0, limit), status };
}

export const FOCUS_OVERSEAS_GEOS = [
  { code: 'US', geoId: '103644278' },
  { code: 'EU', geoId: '91000000' }, // Europe / EMEA
  { code: 'SG', geoId: '102454443' },
  { code: 'MY', geoId: '106808692' },
  { code: 'HK', geoId: '103291313' },
  { code: 'TW', geoId: '104187078' },
  { code: 'CA', geoId: '101174742' },
];

export const EXTENDED_OVERSEAS_GEOS = [
  ...FOCUS_OVERSEAS_GEOS,
  { code: 'JP', geoId: '101355337' },
  { code: 'KR', geoId: '105149562' },
  { code: 'AE', geoId: '104305776' },
  { code: 'SA', geoId: '101004847' },
  { code: 'AU', geoId: '101452733' },
  { code: 'TH', geoId: '105146118' },
  { code: 'ID', geoId: '104370960' },
  { code: 'BR', geoId: '106057199' },
  { code: 'MX', geoId: '103323778' },
];

/**
 * 已登录态 Voyager 按公司 + 海外重点区域精准搜索职位（绕过 IP 属地限制）。
 * @param {import('rebrowser-playwright').Page} page
 * @param {{companyId:string, geos?:Array<{code:string,geoId:string}>, limitPerGeo?:number, csrf?:string}} opts
 */
export async function searchVoyagerCompanyJobs(
  page,
  { companyId, geos = FOCUS_OVERSEAS_GEOS, limitPerGeo = 25, csrf = '' } = {},
) {
  const seen = new Set();
  const collected = [];

  for (const g of geos) {
    const res = await page.evaluate(
      async ({ companyId, geoId, count, csrf, accept }) => {
        const token =
          csrf ||
          (document.cookie.split('; ').find((c) => c.startsWith('JSESSIONID=')) || '')
            .split('=')[1]
            ?.replace(/"/g, '') ||
          '';
        const u =
          `/voyager/api/voyagerJobsDashJobCards?decorationId=com.linkedin.voyager.dash.deco.jobs.search.JobSearchCardsCollection-220` +
          `&count=${count}&q=jobSearch&query=(origin:JOB_SEARCH_PAGE_JOB_FILTER,locationUnion:(geoId:${geoId}),selectedFilters:(company:List(${companyId})))&start=0`;
        try {
          const r = await fetch(u, {
            credentials: 'include',
            headers: { accept, 'csrf-token': token },
          });
          if (!r.ok) return { ok: false, status: r.status, items: [] };
          const j = await r.json();
          const inc = j.included || [];
          const byUrn = new Map();
          for (const x of inc) {
            if (x.entityUrn) byUrn.set(x.entityUrn, x);
          }
          const items = [];
          for (const x of inc) {
            if (!String(x.entityUrn || '').includes('fsd_jobPostingCard:')) continue;
            const m = String(x.entityUrn).match(/fsd_jobPostingCard:\((\d+)/);
            const jobId = m?.[1];
            if (!jobId) continue;
            const title = typeof x.title === 'string' ? x.title : x.title?.text || '';
            const company = x.primaryDescription?.text || '';
            const location = x.secondaryDescription?.text || '';
            if (!title) continue;
            items.push({
              jobId,
              title: title.replace(/\s+/g, ' ').trim(),
              company: company.replace(/\s+/g, ' ').trim(),
              location: location.replace(/\s+/g, ' ').trim(),
              listedAt: null,
              url: `https://www.linkedin.com/jobs/view/${jobId}`,
            });
          }
          return { ok: true, status: r.status, total: j.data?.paging?.total || 0, items };
        } catch (e) {
          return { ok: false, status: 0, error: String(e.message || e), items: [] };
        }
      },
      { companyId, geoId: g.geoId, count: limitPerGeo, csrf, accept: VOYAGER_ACCEPT },
    );

    if (res.status === 429) {
      throw new Error('LinkedIn 限流（429），稍后再试或降低频率');
    }
    for (const item of res.items || []) {
      if (seen.has(item.jobId)) continue;
      seen.add(item.jobId);
      collected.push(item);
    }
    await sleep(rand(600, 1100));
  }

  return { cards: collected, status: 200 };
}

/**
 * 通过公司 LinkedIn slug 解析数字 companyId（用于 f_C 精准过滤）。
 * @param {import('rebrowser-playwright').Page} page
 * @param {string} slug
 * @param {string} csrf
 * @returns {Promise<string|null>}
 */
export async function resolveCompanyIdBySlug(page, slug, csrf = '') {
  if (!slug) return null;
  let decodedSlug = slug;
  try {
    decodedSlug = decodeURIComponent(slug);
  } catch {}
  return page.evaluate(
    async ({ slug, csrf, accept }) => {
      const token =
        csrf ||
        (document.cookie.split('; ').find((c) => c.startsWith('JSESSIONID=')) || '')
          .split('=')[1]
          ?.replace(/"/g, '') ||
        '';
      try {
        const u = `/voyager/api/organization/companies?q=universalName&universalName=${encodeURIComponent(slug)}`;
        const r = await fetch(u, {
          credentials: 'include',
          headers: { accept, 'csrf-token': token },
        });
        if (r.ok) {
          const text = await r.text();
          const m =
            text.match(/urn:li:fs_normalized_company:(\d+)/) ||
            text.match(/urn:li:fsd_company:(\d+)/) ||
            text.match(/urn:li:organization:(\d+)/) ||
            text.match(/"entityUrn":"urn:li:[^:]+:(\d+)"/);
          if (m) return m[1];
        }
      } catch {}
      // Fallback: fetch company page HTML
      try {
        const r2 = await fetch(`/company/${encodeURIComponent(slug)}/`, { credentials: 'include' });
        if (r2.ok) {
          const html = await r2.text();
          const m =
            html.match(/urn:li:fsd_company:(\d+)/) ||
            html.match(/urn:li:organization:(\d+)/) ||
            html.match(/companyId=(\d+)/);
          if (m) return m[1];
        }
      } catch {}
      return null;
    },
    { slug: decodedSlug, csrf, accept: VOYAGER_ACCEPT },
  );
}

/**
 * 批量取 Voyager 职位详情（页面内并发）。
 * @param {import('rebrowser-playwright').Page} page
 * @param {string[]} ids
 * @param {{concurrency?:number, csrf?:string}} opts
 * @returns {Promise<Record<string, {ok:boolean,status?:number,data?:object,error?:string}>>}
 */
export async function fetchJobDetails(page, ids, { concurrency = 4, csrf = '' } = {}) {
  const result = {};
  for (let i = 0; i < ids.length; i += concurrency) {
    const batch = ids.slice(i, i + concurrency);
    const part = await page.evaluate(
      async ({ ids, csrf, accept }) => {
        const token =
          csrf ||
          (document.cookie.split('; ').find((c) => c.startsWith('JSESSIONID=')) || '')
            .split('=')[1]
            ?.replace(/"/g, '') ||
          '';
        const out = {};
        await Promise.all(
          ids.map(async (id) => {
            try {
              const r = await fetch(`/voyager/api/jobs/jobPostings/${id}`, {
                credentials: 'include',
                headers: { accept, 'csrf-token': token },
              });
              if (!r.ok) {
                out[id] = { ok: false, status: r.status };
                return;
              }
              out[id] = { ok: true, data: (await r.json()).data };
            } catch (e) {
              out[id] = { ok: false, error: String(e.message || e) };
            }
          }),
        );
        return out;
      },
      { ids: batch, csrf, accept: VOYAGER_ACCEPT },
    );
    Object.assign(result, part);
    await sleep(rand(200, 500));
  }
  return result;
}

const ABS_TIME = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null);

/** 把毫秒时间戳转成「3 周前」这种展示文案 */
export function relativeTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const diff = Date.now() - ms;
  const units = [
    ['year', 365 * 24 * 3600e3],
    ['month', 30 * 24 * 3600e3],
    ['week', 7 * 24 * 3600e3],
    ['day', 24 * 3600e3],
    ['hour', 3600e3],
    ['minute', 60e3],
  ];
  const zh = { year: '年', month: '个月', week: '周', day: '天', hour: '小时', minute: '分钟' };
  for (const [unit, size] of units) {
    if (Math.abs(diff) >= size) {
      const n = Math.round(diff / size);
      return `${n} ${zh[unit]}前`;
    }
  }
  return '刚刚';
}

/**
 * 详情 JSON → 统一字段。
 * @param {object} card 搜索卡片
 * @param {object|null} d Voyager data
 */
/** 去掉 URL 里的 user:pass（LinkedIn 有些外链带 http://user@host 这种脏数据） */
function sanitizeUrl(raw) {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    u.username = '';
    u.password = '';
    return u.href;
  } catch {
    return null;
  }
}

export function normalizeJob(card, d) {
  const data = d || {};
  const apply = data.applyMethod || {};
  const applyType = String(apply.$type || '').split('.').pop() || null;
  const rawCompanyUrl = apply.companyApplyUrl || null;
  const externalApplyUrl =
    rawCompanyUrl && !/linkedin\.com|licdn\.com/i.test(rawCompanyUrl)
      ? sanitizeUrl(rawCompanyUrl)
      : null;
  const board = externalApplyUrl ? parseBoard(externalApplyUrl) : null;
  const jobId = String(data.jobPostingId || card.jobId);

  return {
    jobId,
    detailOk: Boolean(d),
    title: data.title || card.title || '',
    company: card.company || null,
    location: data.formattedLocation || card.location || null,
    postedAt: ABS_TIME(data.listedAt),
    postedLabel: relativeTime(data.listedAt),
    expireAt: ABS_TIME(data.expireAt),
    applicants: data.estimatedNumberOfApplicants ?? null,
    easyApply: /EasyApply|ComplexOnsiteApply/i.test(applyType || ''),
    applyType,
    applyUrl: externalApplyUrl,
    ats: board?.ats || null,
    atsToken: board?.token || null,
    atsLabel: data.applicantTrackingSystem || null,
    boardKey: board ? `${board.ats}:${board.token}` : null,
    boardUrl: board?.boardUrl || null,
    boardHost: board?.host || null,
    jobState: data.jobState || null,
    employmentType: data.formattedEmploymentStatus || null,
    workplaceType: (data.workplaceTypes || []).join(', ') || null,
    description: data.description?.text || null,
    companyDescription: data.companyDescription || null,
    linkedinJobUrl: `https://www.linkedin.com/jobs/view/${jobId}`,
  };
}