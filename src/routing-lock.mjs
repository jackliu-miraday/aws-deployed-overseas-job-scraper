import fs from 'node:fs';

const STALE_LOCK_MS = 30_000;
const MAX_WAIT_MS = 15_000;

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * 跨语言（Node + Python）POSIX 原子目录锁：使用 `${targetPath}.lockdir`
 */
export function withFileLockSync(targetPath, fn) {
  const lockDir = `${targetPath}.lockdir`;
  const deadline = Date.now() + MAX_WAIT_MS;
  let acquired = false;

  while (Date.now() < deadline) {
    try {
      fs.mkdirSync(lockDir);
      acquired = true;
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const st = fs.statSync(lockDir);
        if (Date.now() - st.mtimeMs > STALE_LOCK_MS) {
          fs.rmdirSync(lockDir);
          continue;
        }
      } catch {}
      sleepSync(25);
    }
  }

  if (!acquired) {
    throw new Error(`等待文件锁超时: ${lockDir}`);
  }

  try {
    return fn();
  } finally {
    try {
      fs.rmdirSync(lockDir);
    } catch {}
  }
}

export function writeJsonAtomicSync(targetPath, data) {
  const tmp = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, targetPath);
}

/**
 * 仅将当前渠道修改过的企业字段增量合并进磁盘最新的 routing.json，避免多渠道并发互相覆盖。
 */
export function mergeRoutingPatchesSync(routingPath, patchesByCompanyId) {
  const entries = Object.entries(patchesByCompanyId || {});
  if (!entries.length) return;

  withFileLockSync(routingPath, () => {
    let disk = { updatedAt: null, companies: {} };
    if (fs.existsSync(routingPath)) {
      try {
        disk = JSON.parse(fs.readFileSync(routingPath, 'utf8'));
      } catch {}
    }
    if (!disk.companies) disk.companies = {};
    for (const [cid, patch] of entries) {
      disk.companies[cid] = { ...(disk.companies[cid] || {}), ...patch };
    }
    disk.updatedAt = new Date().toISOString();
    writeJsonAtomicSync(routingPath, disk);
  });
}
