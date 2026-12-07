/**
 * 极简 HTTP 客户端：超时、重试、429/5xx 退避、UA。
 * 只依赖 Node 18+ 的全局 fetch。
 */

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class HttpError extends Error {
  constructor(status, url, body) {
    super(`HTTP ${status} ${url}`);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
    this.body = body;
  }
}

/**
 * @param {string} url
 * @param {{method?:string, body?:string, headers?:Record<string,string>,
 *          timeout?:number, retries?:number, retryDelay?:number}} opts
 * @returns {Promise<{text:string,status:number,headers:Headers,url:string}>}
 */
export async function request(url, opts = {}) {
  const {
    method = 'GET',
    body,
    headers = {},
    timeout = 25000,
    maxBytes = 12 * 1024 * 1024,
    retries = 2,
    retryDelay = 1200,
  } = opts;

  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    let res;
    try {
      res = await fetch(url, {
        method,
        body,
        signal: ctrl.signal,
        redirect: 'follow',
        headers: {
          'user-agent': UA,
          accept: 'application/json, text/html;q=0.9, */*;q=0.8',
          'accept-language': 'en-US,en;q=0.9,zh-CN;q=0.8',
          ...headers,
        },
      });
    } catch (e) {
      clearTimeout(timer);
      lastErr = e.name === 'AbortError' ? new Error(`timeout ${timeout}ms ${url}`) : e;
      if (attempt < retries) {
        await sleep(retryDelay * (attempt + 1) + Math.random() * 400);
        continue;
      }
      throw lastErr;
    }

    let text = '';
    try {
      // 有些 board 会返回几十 MB（例如 Lever 的 cgsfederal），必须设上限
      const reader = res.body.getReader();
      const chunks = [];
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        if (received > maxBytes) {
          ctrl.abort();
          throw new HttpError(413, url, `响应超过 ${maxBytes} 字节`);
        }
        chunks.push(value);
      }
      text = Buffer.concat(chunks).toString('utf8');
    } catch (e) {
      clearTimeout(timer);
      lastErr = e.name === 'AbortError' ? new Error(`timeout ${timeout}ms ${url}`) : e;
      if (attempt < retries) {
        await sleep(retryDelay * (attempt + 1) + Math.random() * 400);
        continue;
      }
      throw lastErr;
    }
    clearTimeout(timer);

    if (res.ok) return { text, status: res.status, headers: res.headers, url: res.url };

    const retryAfter = Number(res.headers.get('retry-after'));
    const retryable = res.status === 429 || res.status >= 500;
    const err = new HttpError(res.status, url, text.slice(0, 300));
    if (!retryable || attempt >= retries) throw err;

    const wait = Number.isFinite(retryAfter) && retryAfter > 0
      ? retryAfter * 1000
      : retryDelay * (attempt + 1) + Math.random() * 400;
    await sleep(wait);
    lastErr = err;
  }
  throw lastErr;
}

export async function requestJson(url, opts = {}) {
  const res = await request(url, opts);
  try {
    return JSON.parse(res.text);
  } catch {
    throw new Error(`返回不是 JSON: ${url}\n${res.text.slice(0, 200)}`);
  }
}