import { upsertBoard } from '../store.mjs';

/** 有稳定公共接口、能长期监控的 ATS */
export const MONITORABLE_ATS = new Set([
  'greenhouse',
  'lever',
  'ashby',
  'smartrecruiters',
  'workable',
  'recruitee',
  'personio',
  'breezy',
  'workday',
]);

/**
 * 把抓取结果里的 ATS 外链登记成待监控 board。
 * 聚合站（猎聘等）和无法定位看板的官网链接只留在 report 里，不登记。
 */
export function syncBoardsFromJobs(root, jobs, { source = 'linkedin' } = {}) {
  const created = [];
  const updated = [];
  const skipped = [];

  for (const j of jobs) {
    if (!j.boardKey || !j.ats || !j.atsToken) continue;

    if (!MONITORABLE_ATS.has(j.ats)) {
      skipped.push({ ats: j.ats, url: j.applyUrl || j.boardUrl, reason: '非可监控 ATS' });
      continue;
    }

    const payload = {
      ats: j.ats,
      token: j.atsToken,
      company: j.company || null,
      boardUrl: j.boardUrl || null,
      atsLabel: j.atsLabel || null,
      source,
      sourceUrl: j.linkedinJobUrl || null,
      sourceJobId: j.jobId || null,
    };
    // 只有 Workday 需要 host；不要用 undefined 覆盖已有值
    if (j.boardHost) payload.host = j.boardHost;

    const { board, created: isNew } = upsertBoard(root, payload);
    (isNew ? created : updated).push(board.key);
  }

  return { created, updated, skipped };
}