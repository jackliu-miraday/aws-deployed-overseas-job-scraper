/**
 * 会话管理：
 *   .auth/linkedin-cookies.json   ← 浏览器扩展导出的原始 Cookie（源文件，手工更新）
 *   .auth/linkedin-storage.json   ← 本工具转成的 Playwright storageState（派生物，脚本只读它）
 *
 * 两个文件的关系：cookies.json --import--> storage.json。日常只需要重新导出前者再 import。
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, ensureAuthDir, launchLinkedInContext, storagePath } from './browser.mjs';

export function cookieFilePath(root = ROOT) {
  return process.env.COOKIE_FILE || path.join(root, '.auth', 'linkedin-cookies.json');
}

function sameSite(v) {
  const s = String(v || 'Lax');
  if (/^strict$/i.test(s)) return 'Strict';
  if (/^none$/i.test(s)) return 'None';
  return 'Lax';
}

function toExpires(c) {
  if (typeof c.expirationDate === 'number') return c.expirationDate;
  if (typeof c.expires === 'number') return c.expires > 1e12 ? c.expires / 1000 : c.expires;
  return -1;
}

/**
 * 把 Cookie-Editor / EditThisCookie 导出的 JSON 转成 storageState。
 * @returns {{count:number, hasLiAt:boolean, outPath:string}}
 */
export function importCookies(root = ROOT) {
  const file = cookieFilePath(root);
  if (!fs.existsSync(file)) {
    throw new Error(`找不到 Cookie 文件: ${file}\n请从浏览器导出后放到该路径。`);
  }

  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = Array.isArray(raw) ? raw : Array.isArray(raw.cookies) ? raw.cookies : null;
  if (!list?.length) throw new Error('无法识别 Cookie 格式：需要数组，或 { cookies: [...] }');

  const cookies = list
    .filter((c) => /linkedin\.com/i.test(c.domain || '') || /linkedin\.com/i.test(c.host || ''))
    .map((c) => {
      let domain = c.domain || '.linkedin.com';
      if (domain === 'www.linkedin.com') domain = '.linkedin.com';
      return {
        name: c.name,
        value: c.value,
        domain,
        path: c.path || '/',
        expires: toExpires(c),
        httpOnly: Boolean(c.httpOnly),
        secure: c.secure !== false,
        sameSite: sameSite(c.sameSite),
      };
    });

  if (!cookies.length) throw new Error('过滤后没有 linkedin.com 相关 cookie，请确认导出站点正确。');

  ensureAuthDir(root);
  const outPath = storagePath(root);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify({ cookies, origins: [] }, null, 2));

  return {
    count: cookies.length,
    hasLiAt: cookies.some((c) => c.name === 'li_at'),
    outPath,
  };
}

/** Cookie 文件概况（不打印内容） */
export function describeAuth(root = ROOT) {
  const storage = storagePath(root);
  const cookies = cookieFilePath(root);
  const read = (p) => {
    if (!fs.existsSync(p)) return null;
    const st = fs.statSync(p);
    return { path: p, bytes: st.size, mtime: st.mtime.toISOString() };
  };
  let session = null;
  if (fs.existsSync(storage)) {
    try {
      const state = JSON.parse(fs.readFileSync(storage, 'utf8'));
      const liAt = (state.cookies || []).find((c) => c.name === 'li_at');
      session = {
        cookies: (state.cookies || []).length,
        hasLiAt: Boolean(liAt),
        liAtExpires: liAt?.expires > 0 ? new Date(liAt.expires * 1000).toISOString() : null,
      };
    } catch {
      session = null;
    }
  }
  return { raw: read(cookies), storage: read(storage), session };
}

/**
 * 真开一次浏览器验证会话是否还能进 /feed/。
 * @returns {Promise<{ok:boolean, url:string, title:string}>}
 */
export async function checkSession(root = ROOT) {
  const state = storagePath(root);
  if (!fs.existsSync(state)) {
    return { ok: false, url: '', title: '缺少 storageState', reason: 'missing' };
  }
  const { browser, ctx } = await launchLinkedInContext({ storageState: state, headless: true });
  try {
    const page = await ctx.newPage();
    await page.goto('https://www.linkedin.com/feed/', {
      waitUntil: 'domcontentloaded',
      timeout: 45000,
    });
    const url = page.url();
    const title = await page.title().catch(() => '');
    const ok = /linkedin\.com\/feed/i.test(url) && !/login|authwall/i.test(url);
    return { ok, url, title };
  } finally {
    await browser.close();
  }
}