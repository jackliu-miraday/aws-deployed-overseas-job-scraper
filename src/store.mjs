import fs from 'node:fs';
import path from 'node:path';
import { withFileLockSync, writeJsonAtomicSync } from './routing-lock.mjs';

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJsonAtomicSync(file, data);
}

export function dataPaths(root) {
  return {
    data: path.join(root, 'data'),
    boards: path.join(root, 'data', 'boards.json'),
    snapshots: path.join(root, 'data', 'snapshots'),
    monitor: path.join(root, 'data', 'monitor'),
    latest: path.join(root, 'data', 'monitor', 'latest.json'),
    events: path.join(root, 'data', 'monitor', 'events.jsonl'),
  };
}

export function loadBoards(root) {
  const { boards } = dataPaths(root);
  const raw = readJson(boards, { boards: [] });
  const list = Array.isArray(raw) ? raw : raw.boards || [];
  return list.filter((b) => b && b.ats && b.token);
}

export function saveBoards(root, list) {
  const { boards } = dataPaths(root);
  const sorted = [...list].sort((a, b) => a.key.localeCompare(b.key));
  writeJson(boards, { updatedAt: new Date().toISOString(), boards: sorted });
}

/** 新增或更新一个 board；按 ats+token 去重 */
export function upsertBoard(root, incoming) {
  const { boards } = dataPaths(root);
  fs.mkdirSync(path.dirname(boards), { recursive: true });
  return withFileLockSync(boards, () => {
    const key = `${incoming.ats}:${incoming.token}`;
    const list = loadBoards(root);
    const idx = list.findIndex((b) => b.key === key || `${b.ats}:${b.token}` === key);
    const now = new Date().toISOString();

    if (idx >= 0) {
      const prev = list[idx];
      list[idx] = {
        ...prev,
        ...incoming,
        key,
        addedAt: prev.addedAt || now,
        // source 信息只在首次记录
        source: prev.source || incoming.source || null,
        sourceUrl: prev.sourceUrl || incoming.sourceUrl || null,
        sourceJobId: prev.sourceJobId || incoming.sourceJobId || null,
      };
      saveBoards(root, list);
      return { board: list[idx], created: false };
    }

    const board = {
      key,
      company: incoming.company || null,
      source: incoming.source || null,
      sourceUrl: incoming.sourceUrl || null,
      sourceJobId: incoming.sourceJobId || null,
      ...incoming,
      addedAt: now,
    };
    board.key = key;
    list.push(board);
    saveBoards(root, list);
    return { board, created: true };
  });
}

/** 更新单个 board 的运行状态（lastOkAt / lastError / nextRetryAt） */
export function updateBoard(root, key, patch) {
  const { boards } = dataPaths(root);
  fs.mkdirSync(path.dirname(boards), { recursive: true });
  return withFileLockSync(boards, () => {
    const list = loadBoards(root);
    const idx = list.findIndex((b) => b.key === key);
    if (idx < 0) return null;
    list[idx] = { ...list[idx], ...patch };
    saveBoards(root, list);
    return list[idx];
  });
}

export function snapshotFile(root, key) {
  const { snapshots } = dataPaths(root);
  const safe = String(key).replace(/[^A-Za-z0-9._-]+/g, '__');
  return path.join(snapshots, `${safe}.json`);
}

export function loadSnapshot(root, key) {
  return readJson(snapshotFile(root, key), null);
}

export function saveSnapshot(root, key, snapshot) {
  writeJson(snapshotFile(root, key), snapshot);
}

export function appendEvents(root, events) {
  if (!events.length) return;
  const { events: file } = dataPaths(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lines = events.map((e) => JSON.stringify(e)).join('\n') + '\n';
  fs.appendFileSync(file, lines);
}