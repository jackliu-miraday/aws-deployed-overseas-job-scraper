import test from 'node:test';
import assert from 'node:assert/strict';
import { diffJobs } from '../src/ats/monitor.mjs';

const job = (id, title = 'Engineer', location = 'Remote') => ({ id, title, location });

test('新开 / 关闭 / 变更', () => {
  const prev = [job('1'), job('2', 'Old Title'), job('3')];
  const curr = [job('1'), job('2', 'New Title'), job('4', 'Staff')];
  const d = diffJobs(prev, curr);

  assert.deepEqual(d.opened.map((j) => j.id), ['4']);
  assert.deepEqual(d.closed.map((j) => j.id), ['3']);
  assert.deepEqual(d.changed.map((j) => j.id), ['2']);
});

test('空快照：全部算新开（用于非首次但有增量的场景）', () => {
  const d = diffJobs([], [job('1'), job('2')]);
  assert.equal(d.opened.length, 2);
  assert.equal(d.closed.length, 0);
});

test('完全一致：无 diff', () => {
  const list = [job('1'), job('2')];
  const d = diffJobs(list, list);
  assert.equal(d.opened.length + d.closed.length + d.changed.length, 0);
});