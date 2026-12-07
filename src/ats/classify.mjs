/**
 * 从 Apply 外链识别 ATS（招聘系统）并解析 board 标识。
 *
 * 例：
 *   https://job-boards.greenhouse.io/vercel/jobs/6231864004  → { ats:'greenhouse', token:'vercel' }
 *   https://jobs.lever.co/leverdemo/abc                      → { ats:'lever', token:'leverdemo' }
 *   https://jobs.ashbyhq.com/ramp/34413f8d-...               → { ats:'ashby', token:'ramp' }
 *   https://jobs.smartrecruiters.com/BoschGroup/744000...    → { ats:'smartrecruiters', token:'BoschGroup' }
 *   https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/job/... → { ats:'workday', token:'nvidia/NVIDIAExternalCareerSite' }
 *
 * 识别不出来但确实是外链的，归为 { ats:'html' }（页面启发式，见 providers.mjs）。
 */

const LINKEDIN_HOSTS = /(^|\.)(linkedin\.com|licdn\.com|lnkd\.in)$/i;

/** 职位聚合/转载站：记 applyUrl，但不当作真相源监控 */
const AGGREGATOR_HOSTS = [
  /liepin\.com$/,
  /51job\.com$/,
  /zhaopin\.com$/,
  /zhipin\.com$/,
  /lagou\.com$/,
  /maimai\.cn$/,
  /indeed\.com$/,
  /glassdoor\.com$/,
  /monster\.com$/,
  /ziprecruiter\.com$/,
  /dice\.com$/,
  /seek\.com\.au$/,
  /jobsdb\.com$/,
  /stepstone\./,
  /totaljobs\.com$/,
  /reed\.co\.uk$/,
  /naukri\.com$/,
  /efinancialcareers\./,
];

/** 支持的 provider 元信息（monitor=false 表示没有稳定公共接口） */
export const PROVIDERS = {
  aggregator: { label: '聚合站（不可直接监控）', monitor: false },
  comeet: { label: 'Comeet（无公开接口）', monitor: false },
  greenhouse: { label: 'Greenhouse', monitor: true },
  lever: { label: 'Lever', monitor: true },
  ashby: { label: 'Ashby', monitor: true },
  smartrecruiters: { label: 'SmartRecruiters', monitor: true },
  workable: { label: 'Workable', monitor: true },
  recruitee: { label: 'Recruitee', monitor: true },
  personio: { label: 'Personio', monitor: true },
  breezy: { label: 'Breezy', monitor: true },
  workday: { label: 'Workday', monitor: true },
  html: { label: 'HTML 启发式', monitor: true, heuristic: true },
};

export function isLinkedInHost(host) {
  return LINKEDIN_HOSTS.test(host || '');
}

function mk(ats, token, boardUrl, applyUrl, extra = {}) {
  if (!token) return null;
  return {
    ats,
    token: String(token),
    boardUrl: boardUrl || null,
    applyUrl: applyUrl || null,
    ...extra,
  };
}

/** 去掉 www. 前缀 */
function bareHost(host) {
  return String(host || '').toLowerCase().replace(/^www\./, '');
}

/** {token}.suffix → token；不匹配返回 null */
function subBefore(host, suffix) {
  if (!host.endsWith(suffix)) return null;
  const token = host.slice(0, -suffix.length);
  return token && !token.includes('.') ? token : token || null;
}

/**
 * 解析一条 URL 所属的 ATS board。
 * @param {string} url
 * @returns {{ats:string, token:string, boardUrl:string|null, applyUrl:string, host?:string}|null}
 */
export function parseBoard(url) {
  if (!url) return null;
  let u;
  try {
    u = new URL(url, 'https://invalid.local');
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;

  const host = bareHost(u.hostname);

  // LinkedIn / 邮件通知的跳转包装：?url=<目标>（要在「LinkedIn 直接返回 null」之前处理）
  if (/\/redir\/redirect$/i.test(u.pathname) || /\/safety\/go$/i.test(u.pathname)) {
    const target = u.searchParams.get('url');
    if (target) {
      try {
        return parseBoard(decodeURIComponent(target));
      } catch {
        return parseBoard(target);
      }
    }
  }

  if (isLinkedInHost(host)) return null;

  const parts = u.pathname.split('/').filter(Boolean);
  const q = (k) => u.searchParams.get(k) || null;

  // ---- Greenhouse: boards.greenhouse.io/{token} | job-boards.greenhouse.io/{token}
  //      | greenhouse.io/embed/job_board?for={token}
  if (host === 'greenhouse.io' || host.endsWith('.greenhouse.io')) {
    let token = parts[0] === 'embed' ? q('for') || q('board') || q('token') : parts[0];
    token = token || q('for') || q('board') || q('token');
    const boardUrl = token ? `https://job-boards.greenhouse.io/${token}` : null;
    return mk('greenhouse', token, boardUrl, u.href);
  }

  // ---- Lever: jobs.lever.co/{token}/{id}
  if (host === 'jobs.lever.co' || host === 'lever.co') {
    const token = host === 'jobs.lever.co' ? parts[0] : parts[1];
    return mk('lever', token, token ? `https://jobs.lever.co/${token}` : null, u.href);
  }

  // ---- Ashby: jobs.ashbyhq.com/{token}/{id}
  if (host === 'jobs.ashbyhq.com' || host === 'ashbyhq.com') {
    const token = host === 'jobs.ashbyhq.com' ? parts[0] : parts[1];
    return mk('ashby', token, token ? `https://jobs.ashbyhq.com/${token}` : null, u.href);
  }

  // ---- SmartRecruiters: jobs.smartrecruiters.com/{token}/{id}
  if (host === 'jobs.smartrecruiters.com' || host === 'careers.smartrecruiters.com') {
    const token = parts[0];
    return mk('smartrecruiters', token, token ? `https://jobs.smartrecruiters.com/${token}` : null, u.href);
  }

  // ---- Comeet: www.comeet.com/jobs/{token}/{id}
  if (host === 'comeet.com' || host === 'www.comeet.com') {
    const i = parts.indexOf('jobs');
    const token = i >= 0 ? parts[i + 1] : null;
    return mk('comeet', token, token ? `https://www.comeet.com/jobs/${token}` : null, u.href);
  }

  // ---- Workable: apply.workable.com/{token}/... 或 {token}.workable.com
  if (host === 'apply.workable.com') {
    const token = parts[0] === 'j' ? null : parts[0];
    return mk('workable', token, token ? `https://apply.workable.com/${token}/` : null, u.href);
  }
  {
    const token = subBefore(host, '.workable.com');
    if (token && token !== 'apply') {
      return mk('workable', token, `https://apply.workable.com/${token}/`, u.href);
    }
  }

  // ---- Recruitee: {token}.recruitee.com
  {
    const token = subBefore(host, '.recruitee.com');
    if (token) return mk('recruitee', token, `https://${token}.recruitee.com/`, u.href);
  }

  // ---- Personio: {token}.jobs.personio.de|com
  {
    const token =
      subBefore(host, '.jobs.personio.de') || subBefore(host, '.jobs.personio.com');
    if (token) {
      const tld = host.endsWith('.de') ? 'de' : 'com';
      return mk('personio', token, `https://${token}.jobs.personio.${tld}/`, u.href);
    }
  }

  // ---- Breezy: {token}.breezy.hr
  {
    const token = subBefore(host, '.breezy.hr');
    if (token) return mk('breezy', token, `https://${token}.breezy.hr/`, u.href);
  }

  // ---- Teamtailor: {token}.teamtailor.com（无公共 API，走 HTML 启发式）
  {
    const token = subBefore(host, '.teamtailor.com');
    if (token) return mk('html', host, `https://${host}/jobs`, u.href, { atsLabel: 'teamtailor' });
  }

  // ---- Workday: {tenant}.wd{n}.myworkdayjobs.com/{site}/job/...
  if (/\.myworkdayjobs\.com$/i.test(host)) {
    const tenant = host.split('.')[0];
    const site = parts[0];
    if (tenant && site) {
      return mk('workday', `${tenant}/${site}`, `https://${host}/${site}`, u.href, {
        host,
        tenant,
        site,
      });
    }
  }

  // ---- iCIMS 等其余 ATS：先归为 html 启发式
  if (/\.icims\.com$/i.test(host) || /\.taleo\.net$/i.test(host)) {
    return mk('html', host, `${u.origin}${u.pathname}`, u.href, { atsLabel: host.split('.')[0] });
  }

  // ---- 聚合站：只记录，不登记为监控 board
  if (AGGREGATOR_HOSTS.some((re) => re.test(host))) {
    return mk('aggregator', host, null, u.href);
  }

  // ---- 其它外链：公司官网 careers 等，用 HTML 抓
  return mk('html', `${host}${u.pathname.replace(/\/$/, '')}`, u.href, u.href);
}

/** 兼容旧接口：只要 ats 名字 */
export function classifyAts(url) {
  return parseBoard(url)?.ats ?? null;
}

/** board 的唯一键，用于去重/存快照 */
export function boardKeyOf(board) {
  if (!board?.ats) return null;
  return `${board.ats}:${board.token}`;
}

/** 快照文件名（token 里可能有 / 或 ?） */
export function safeFileName(key) {
  return String(key).replace(/[^A-Za-z0-9._-]+/g, '__');
}