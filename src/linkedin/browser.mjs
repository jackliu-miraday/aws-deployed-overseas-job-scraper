/**
 * 浏览器启动：rebrowser-playwright（CDP 补丁）+ 本机真 Chrome。
 * 不需要伪装 JS：LinkedIn 的接口本来就在页面上下文里正常返回。
 */
import { chromium } from 'rebrowser-playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 仓库根目录（src/linkedin → 根） */
export const ROOT = path.resolve(__dirname, '..', '..');

export function storagePath(root = ROOT) {
  return process.env.LINKEDIN_STORAGE || path.join(root, '.auth', 'linkedin-storage.json');
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const rand = (a, b) => a + Math.random() * (b - a);

/**
 * @param {{storageState?:string, headless?:boolean}} opts
 */
export async function launchLinkedInContext({ storageState, headless = true } = {}) {
  const browser = await chromium.launch({
    headless,
    channel: 'chrome',
    args: ['--disable-blink-features=AutomationControlled', '--no-default-browser-check'],
  });

  const ctxOpts = {
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    colorScheme: 'light',
    ignoreHTTPSErrors: true,
  };
  if (storageState && fs.existsSync(storageState)) ctxOpts.storageState = storageState;

  const ctx = await browser.newContext(ctxOpts);
  return { browser, ctx };
}

export function ensureAuthDir(root = ROOT) {
  fs.mkdirSync(path.join(root, '.auth'), { recursive: true });
}