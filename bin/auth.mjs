#!/usr/bin/env node
/**
 * 会话管理。
 *
 *   npm run auth:import    把 .auth/linkedin-cookies.json 转成 storageState
 *   npm run auth:status    看看两个文件的状态 + 真开浏览器验证是否还能登录
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importCookies, describeAuth, checkSession } from '../src/linkedin/auth.mjs';
import { parseArgs } from '../src/args.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { positional } = parseArgs();
const cmd = positional[0] || 'status';

if (cmd === 'import') {
  try {
    const r = importCookies(root);
    console.log(`已导入 ${r.count} 条 cookie → ${r.outPath}`);
    if (!r.hasLiAt) console.log('警告: 没有 li_at，登录态可能不完整。');
    console.log('下一步: npm run auth:status 验证');
  } catch (e) {
    console.error(`导入失败: ${e.message}`);
    process.exit(1);
  }
} else if (cmd === 'status') {
  const info = describeAuth(root);
  const fmt = (x) => (x ? `${x.bytes} B  ${x.mtime}  ${x.path}` : '（不存在）');
  console.log('原始 Cookie  :', fmt(info.raw));
  console.log('storageState :', fmt(info.storage), '← 脚本实际读这个');
  if (info.session) {
    console.log(
      `  cookies=${info.session.cookies}  li_at=${info.session.hasLiAt ? '有' : '无'}` +
        (info.session.liAtExpires ? `  过期=${info.session.liAtExpires}` : ''),
    );
  }

  const check = await checkSession(root).catch((e) => ({ ok: false, url: '', title: String(e.message) }));
  console.log(
    check.ok
      ? `登录态: 有效（${check.url}）`
      : `登录态: 失效（${check.url || check.title}）→ 重新导出 Cookie 后 npm run auth:import`,
  );
  if (!check.ok) process.exit(1);
} else {
  console.error(`未知命令: ${cmd}（可用: import | status）`);
  process.exit(1);
}