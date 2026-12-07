import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  upsertBoard,
  updateBoard,
  loadBoards,
  saveSnapshot,
  loadSnapshot,
  appendEvents,
  dataPaths,
} from '../src/store.mjs';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'kerui-test-'));
}

test('upsertBoard 按 ats:token 去重', () => {
  const root = tmpRoot();
  const a = upsertBoard(root, { ats: 'greenhouse', token: 'acme', company: 'Acme' });
  assert.equal(a.created, true);
  assert.equal(a.board.key, 'greenhouse:acme');

  const b = upsertBoard(root, { ats: 'greenhouse', token: 'acme', company: 'Acme Inc' });
  assert.equal(b.created, false);
  assert.equal(loadBoards(root).length, 1);
  assert.equal(loadBoards(root)[0].company, 'Acme Inc');
  assert.ok(loadBoards(root)[0].addedAt);

  fs.rmSync(root, { recursive: true, force: true });
});

test('updateBoard 写入冷却字段', () => {
  const root = tmpRoot();
  upsertBoard(root, { ats: 'workday', token: 'x/site', company: 'X' });
  const next = new Date(Date.now() + 6 * 3600e3).toISOString();
  const b = updateBoard(root, 'workday:x/site', { nextRetryAt: next, lastError: '429' });

  assert.equal(b.nextRetryAt, next);
  assert.equal(loadBoards(root)[0].lastError, '429');
  assert.equal(updateBoard(root, 'missing:key', { lastError: 'x' }), null);

  fs.rmSync(root, { recursive: true, force: true });
});

test('快照读写与事件追加', () => {
  const root = tmpRoot();
  const key = 'greenhouse:acme';
  assert.equal(loadSnapshot(root, key), null);

  saveSnapshot(root, key, { boardKey: key, total: 2, jobs: [{ id: '1' }, { id: '2' }] });
  const s = loadSnapshot(root, key);
  assert.equal(s.total, 2);
  assert.ok(fs.existsSync(path.join(dataPaths(root).snapshots, 'greenhouse__acme.json')));

  appendEvents(root, [{ at: '2026-01-01T00:00:00Z', type: 'opened' }]);

  const lines = fs
    .readFileSync(dataPaths(root).events, 'utf8')
    .trim()
    .split('\n');
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).type, 'opened');

  fs.rmSync(root, { recursive: true, force: true });
});