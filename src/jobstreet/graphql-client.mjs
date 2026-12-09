/**
 * JobStreet GraphQL 搜索客户端（纯 API，不需要浏览器）。
 *
 * 底层是 scripts/jobstreet_graphql.py：curl_cffi + impersonate=chrome 调
 * https://my.jobstreet.com/graphql 的 JobSearchV7Shadow。
 *
 * 为什么不用 REST /api/jobsearch：
 * 该路径在当前出口 IP 上是 Cloudflare 硬 403，即使浏览器已登录/已过验证也一样；
 * 而 GraphQL 用 Chrome TLS 指纹可以直接 200。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

/** 把 GraphQL 的 job 对象映射成项目统一字段。 */
export function normalizeGraphqlJob(job, site) {
  const location = job?.location || {};
  const city = location.displayName?.text || '';
  const countryCode = location.countryCode || site.country;
  const locText = city ? [city, countryCode].filter(Boolean).join(', ') : site.fallbackLoc || countryCode;
  return {
    jobId: String(job?.id || '').trim(),
    title: job?.title || '',
    employer: job?.advertiser?.name || job?.organisation?.name || '',
    location: locText,
    country: site.country,
    url: `${site.baseUrl}/job/${job?.id}`,
    postedAt: job?.listedAt?.dateTimeUtc || job?.listedAt?.label || '',
    lastSeenAt: new Date().toISOString(),
  };
}

export class JobStreetGraphQLClient {
  constructor({ root, timeoutMs = 60000 } = {}) {
    if (!root) throw new Error('JobStreetGraphQLClient 需要 root');
    this.root = root;
    this.timeoutMs = timeoutMs;
    this.child = null;
    this.pending = new Map();
    this.nextId = 1;
    this.stderrTail = '';
  }

  pythonPath() {
    const venv = path.join(this.root, '.venv', 'bin', 'python');
    return fs.existsSync(venv) ? venv : 'python3';
  }

  async start() {
    if (this.child) return;
    const script = path.join(this.root, 'scripts', 'jobstreet_graphql.py');
    if (!fs.existsSync(script)) throw new Error(`找不到 GraphQL 桥: ${script}`);

    const child = spawn(this.pythonPath(), [script], {
      cwd: this.root,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    });
    this.child = child;

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      line = line.trim();
      if (!line) return;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    });

    child.stderr.on('data', (chunk) => {
      this.stderrTail = (this.stderrTail + chunk.toString()).slice(-2000);
    });

    const failAll = (error) => {
      for (const [id, waiter] of this.pending) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
        this.pending.delete(id);
      }
    };

    child.on('error', (error) => {
      this.child = null;
      failAll(new Error(`GraphQL 桥启动失败: ${error.message}`));
    });
    child.on('exit', (code, signal) => {
      this.child = null;
      const tail = this.stderrTail.trim();
      failAll(
        new Error(
          `GraphQL 桥退出 (code=${code}, signal=${signal})${tail ? `: ${tail}` : ''}`,
        ),
      );
    });
  }

  async search({ country, locale, timezone, text, page = 1, pageSize = 30 }) {
    await this.start();
    const id = this.nextId++;
    const request = { id, country, locale, timezone, text, page, pageSize };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `GraphQL 请求超时 (${this.timeoutMs}ms): ${country} ${text}。` +
              '本机若用 Clash/Surge，请确认系统代理已开启；或设置 JOBSTREET_PROXY_URL=direct 强制直连。',
          ),
        );
      }, this.timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify(request)}\n`, (error) => {
        if (error) {
          this.pending.delete(id);
          clearTimeout(timer);
          reject(error);
        }
      });
    });
  }

  /** 搜索一个站点，返回 { status, total, items, error? }。 */
  async searchJobs({ site, text, page = 1, pageSize = 30 }) {
    const response = await this.search({
      country: site.country,
      locale: site.locale,
      timezone: site.timezone,
      text,
      page,
      pageSize,
    });
    if (response.status !== 200) return response;
    const items = (response.jobs || [])
      .map((job) => normalizeGraphqlJob(job, site))
      .filter((item) => item.jobId);
    return { ...response, items };
  }

  close() {
    if (!this.child) return;
    try {
      this.child.stdin.end();
    } catch {
      /* ignore */
    }
    try {
      this.child.kill('SIGTERM');
    } catch {
      /* ignore */
    }
    this.child = null;
  }
}
