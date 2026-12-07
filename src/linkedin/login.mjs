/**
 * 账号密码登录（不推荐，仅在没法导出 Cookie 时用）。
 *
 *   LINKEDIN_EMAIL=you@example.com LINKEDIN_PASSWORD='***' npm run auth:login
 *
 * 触发验证码时：在浏览器里手动完成，然后回终端按 Enter。
 */
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { ensureAuthDir, launchLinkedInContext, rand, ROOT, sleep, storagePath } from './browser.mjs';

const email = process.env.LINKEDIN_EMAIL;
const password = process.env.LINKEDIN_PASSWORD;

if (!email || !password) {
  console.error('请设置 LINKEDIN_EMAIL 与 LINKEDIN_PASSWORD');
  process.exit(1);
}

ensureAuthDir(ROOT);
const { browser, ctx } = await launchLinkedInContext({ headless: false });
const page = await ctx.newPage();

console.log('打开登录页...');
await page.goto('https://www.linkedin.com/login', {
  waitUntil: 'domcontentloaded',
  timeout: 60000,
});
await sleep(rand(800, 1500));

await page.fill('#username', email);
await sleep(rand(400, 900));
await page.fill('#password', password);
await sleep(rand(400, 800));
await page.click('button[type="submit"]');

console.log('等待登录结果（如有验证码，请在浏览器里完成）...');
await sleep(5000);

const rl = readline.createInterface({ input, output });
await rl.question('确认已进入 LinkedIn 首页后，按 Enter 保存会话...');
rl.close();

const out = storagePath(ROOT);
await ctx.storageState({ path: out });
console.log(`已保存会话 → ${out}`);
console.log('下一步: npm run auth:status');
await browser.close();