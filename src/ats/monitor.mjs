/**
 * 开/关岗监控：拉 board 当前在招职位 → 与上次快照比对 → 产出 opened / closed / changed。
 */
import { loadSnapshot, saveSnapshot, appendEvents } from '../store.mjs';
import { fetchBoardJobs } from './providers.mjs';

/**
 * @param {Array} prev 上次快照的 jobs
 * @param {Array} curr 本次拉到的 jobs
 */
export function diffJobs(prev = [], curr = []) {
  const prevMap = new Map(prev.map((j) => [j.id, j]));
  const currMap = new Map(curr.map((j) => [j.id, j]));

  const opened = curr.filter((j) => !prevMap.has(j.id));
  const closed = prev.filter((j) => !currMap.has(j.id));
  const changed = curr.filter((j) => {
    const p = prevMap.get(j.id);
    return p && (p.title !== j.title || p.location !== j.location);
  });

  return { opened, closed, changed };
}

/**
 * 监控单个 board：首次只建基线，不报「全量开岗」。
 * @param {string} root 仓库根
 * @param {object} board
 * @param {{now?:Date, save?:boolean}} opts
 */
export async function monitorBoard(root, board, { now = new Date(), save = true } = {}) {
  const prev = loadSnapshot(root, board.key);
  const jobs = await fetchBoardJobs(board);

  const snapshot = {
    boardKey: board.key,
    ats: board.ats,
    token: board.token,
    company: board.company || null,
    fetchedAt: now.toISOString(),
    total: jobs.length,
    jobs,
  };

  const firstRun = !prev;
  const diff = firstRun ? { opened: [], closed: [], changed: [] } : diffJobs(prev.jobs || [], jobs);

  if (save) {
    saveSnapshot(root, board.key, snapshot);
    if (!firstRun) {
      const at = now.toISOString();
      const events = [
        ...diff.opened.map((j) => ({ at, boardKey: board.key, type: 'opened', job: j })),
        ...diff.closed.map((j) => ({ at, boardKey: board.key, type: 'closed', job: j })),
        ...diff.changed.map((j) => ({ at, boardKey: board.key, type: 'changed', job: j })),
      ];
      appendEvents(root, events);
    }
  }

  return {
    boardKey: board.key,
    ats: board.ats,
    company: board.company || null,
    ok: true,
    firstRun,
    total: jobs.length,
    prevTotal: prev?.total ?? null,
    opened: diff.opened,
    closed: diff.closed,
    changed: diff.changed,
  };
}

export function summarize(results) {
  return {
    boards: results.length,
    ok: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    opened: results.reduce((n, r) => n + (r.opened?.length || 0), 0),
    closed: results.reduce((n, r) => n + (r.closed?.length || 0), 0),
    changed: results.reduce((n, r) => n + (r.changed?.length || 0), 0),
  };
}