/**
 * LinkedIn Guest 接口 + 短连接隧道代理（支持动态 IP 切换）
 *
 * 关键规则（参考 aws-deployed-overseas-job & 快代理隧道要求）：
 * 1. 严禁在动态换 IP 代理上携带个人登录态 Cookie（li_at），只走免登录 Guest 接口。
 * 2. 禁用 keep-alive（每次新建 TCP + TLS 隧道并在完成后销毁），确保隧道网关按请求切换出口 IP。
 * 3. 非 200（含 429/999/authwall）立即销毁隧道并重试 1 次；407/456 明确抛出代理鉴权/配额异常。
 */
import http from 'node:http';
import tls from 'node:tls';
import fs from 'node:fs';
import path from 'node:path';
import { parseJobCards, stripTags } from './api.mjs';

export function loadProxyUrl(root) {
  if (process.env.LINKEDIN_PROXY_URL) return process.env.LINKEDIN_PROXY_URL.trim();
  if (root) {
    const envPath = path.join(root, '.env');
    if (fs.existsSync(envPath)) {
      const m = fs.readFileSync(envPath, 'utf8').match(/^LINKEDIN_PROXY_URL=(.+)$/m);
      if (m?.[1]?.trim()) return m[1].trim();
    }
  }
  return '';
}

function connectUpstream(upstreamUrl, targetHost, targetPort, timeoutMs) {
  const u = new URL(upstreamUrl);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: u.hostname,
      port: Number(u.port || 80),
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: { Host: `${targetHost}:${targetPort}` },
      agent: false,
      timeout: timeoutMs,
    });
    req.on('connect', (res, sock) => {
      if (res.statusCode !== 200) {
        sock.destroy();
        return reject(new Error(`Upstream CONNECT failed: HTTP ${res.statusCode}`));
      }
      resolve(sock);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Upstream CONNECT timeout')));
    req.end();
  });
}

export async function proxyGet(targetUrl, proxyUrlStr, timeoutMs = 8000) {
  const p = new URL(proxyUrlStr);
  const authHeader =
    p.username || p.password
      ? 'Basic ' + Buffer.from(`${decodeURIComponent(p.username)}:${decodeURIComponent(p.password)}`).toString('base64')
      : null;

  const upstreamUrl = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '';
  const upstreamSock = upstreamUrl
    ? await connectUpstream(upstreamUrl, p.hostname, Number(p.port || 80), timeoutMs)
    : null;

  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const port = u.port || 443;
    const headers = {
      Host: `${u.hostname}:${port}`,
      'Proxy-Connection': 'close',
    };
    if (authHeader) headers['Proxy-Authorization'] = authHeader;

    const reqOpts = {
      host: p.hostname,
      port: Number(p.port || 80),
      method: 'CONNECT',
      path: `${u.hostname}:${port}`,
      headers,
      timeout: timeoutMs,
    };
    if (upstreamSock) {
      reqOpts.createConnection = () => upstreamSock;
    } else {
      reqOpts.agent = false;
    }

    const req = http.request(reqOpts);

    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        const err = new Error(`Proxy CONNECT failed: HTTP ${res.statusCode}`);
        err.proxyStatus = res.statusCode;
        return reject(err);
      }
      const tlsSock = tls.connect({ socket, servername: u.hostname }, () => {
        const rawReq =
          `GET ${u.pathname}${u.search} HTTP/1.1\r\n` +
          `Host: ${u.hostname}\r\n` +
          `User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36\r\n` +
          `Accept-Language: en-US,en;q=0.9\r\n` +
          `Connection: close\r\n\r\n`;
        tlsSock.write(rawReq);
      });

      const chunks = [];
      tlsSock.on('data', (d) => chunks.push(d));
      tlsSock.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const idx = raw.indexOf('\r\n\r\n');
        const head = idx >= 0 ? raw.slice(0, idx) : raw;
        const body = idx >= 0 ? raw.slice(idx + 4) : '';
        const headLines = head.split('\r\n');
        const status = Number(headLines[0].split(' ')[1] || 0);
        const resHeaders = {};
        for (const line of headLines.slice(1)) {
          const colon = line.indexOf(':');
          if (colon > 0) {
            resHeaders[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
          }
        }
        tlsSock.destroy();
        socket.destroy();
        resolve({ status, headers: resHeaders, body });
      });
      tlsSock.on('error', (e) => {
        socket.destroy();
        reject(e);
      });
    });

    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Proxy CONNECT timeout')));
    req.end();
  });
}

export function parseRetryAfterSec(headers = {}, fallbackSec = 60) {
  const raw = headers['retry-after'];
  if (raw != null && String(raw).trim() !== '') {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return Math.max(1, Math.ceil(n));
    const dt = Date.parse(String(raw));
    if (Number.isFinite(dt)) return Math.max(1, Math.ceil((dt - Date.now()) / 1000));
  }
  return fallbackSec;
}

/**
 * 参考 MiraTeams/aws-deployed-overseas-job (82b7eba) 的 429/403/999 分离策略：
 * - 407 / 456：代理鉴权或白名单失败，立即停止。
 * - 429：尊重 Retry-After 或指数退避（默认 60s 起），不盲目连撞隧道。
 * - 403 / 451：访问拒绝/地区重定向，保留任务不判死，按长冷却退避。
 * - 999 / 5xx / 网络超时 / authwall：断连换新出口 IP 立即重试。
 */
export async function fetchWithProxyRotation(url, proxyUrl, { retries = 4, maxRateWaitSec = 90 } = {}) {
  let lastErr;
  let rateStreak = 0;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await proxyGet(url, proxyUrl);
      if (res.status === 200) {
        if (/\/authwall|\/checkpoint|\/login/i.test(res.body.slice(0, 1500))) {
          const err = new Error('LinkedIn authwall/login_required');
          err.status = 999;
          throw err;
        }
        return res.body;
      }
      const err = new Error(`LinkedIn Guest HTTP ${res.status}`);
      err.status = res.status;
      err.headers = res.headers || {};
      throw err;
    } catch (e) {
      lastErr = e;
      if (e.proxyStatus === 407 || e.proxyStatus === 456) throw e;
      if (e.status === 403 || e.status === 451) throw e;
      if (i >= retries) break;

      if (e.status === 429) {
        rateStreak++;
        const waitSec = Math.min(maxRateWaitSec, parseRetryAfterSec(e.headers, 15 * 2 ** (rateStreak - 1)));
        await new Promise((r) => setTimeout(r, waitSec * 1000));
      } else {
        // 999 / 5xx / timeout: 新隧道换 IP 后短退避重试
        await new Promise((r) => setTimeout(r, 1200));
      }
    }
  }
  throw lastErr;
}

export function buildGuestSearchUrl({ companyId, location = '', fTpr = 'r604800', start = 0 }) {
  const params = new URLSearchParams({
    f_C: String(companyId),
    sortBy: 'DD',
    start: String(start),
  });
  if (location) params.set('location', location);
  if (fTpr) params.set('f_TPR', fTpr);
  return `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?${params.toString()}`;
}

export async function searchGuestJobsViaProxy({ companyId, location = '', fTpr = 'r604800', limit = 25, proxyUrl }) {
  const seen = new Set();
  const out = [];
  for (let start = 0; out.length < limit; start += 10) {
    const url = buildGuestSearchUrl({ companyId, location, fTpr, start });
    const html = await fetchWithProxyRotation(url, proxyUrl, { retries: 1 });
    const cards = parseJobCards(html);
    if (!cards.length) break;
    let added = 0;
    for (const c of cards) {
      if (seen.has(c.jobId)) continue;
      seen.add(c.jobId);
      out.push(c);
      added++;
    }
    if (!added) break;
  }
  return out.slice(0, limit);
}

export function parseGuestJobDetailHtml(html, jobId) {
  const applyMatch =
    html.match(/<a[^>]*class="[^"]*apply-button[^"]*"[^>]*href="([^"]+)"/i) ||
    html.match(/data-apply-url="([^"]+)"/i);
  const title = stripTags(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '');
  const location = stripTags(html.match(/<span[^>]*topcard__flavor--bullet[^>]*>([\s\S]*?)<\/span>/i)?.[1] || '');
  return {
    jobId: String(jobId),
    title: title || null,
    location: location || null,
    applyUrl: applyMatch?.[1] || null,
  };
}
