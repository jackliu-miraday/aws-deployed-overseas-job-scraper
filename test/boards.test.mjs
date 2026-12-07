import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncBoardsFromJobs } from '../src/ats/boards.mjs';
import { loadBoards } from '../src/store.mjs';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'kerui-boards-'));
}

const job = (over = {}) => ({
  jobId: '1',
  boardKey: null,
  ats: null,
  atsToken: null,
  boardUrl: null,
  boardHost: null,
  company: 'Acme',
  linkedinJobUrl: 'https://www.linkedin.com/jobs/view/1',
  ...over,
});

test('只登记可监控 ATS；聚合站与 html 跳过', () => {
  const root = tmpRoot();
  const res = syncBoardsFromJobs(root, [
    job({
      jobId: '1',
      boardKey: 'greenhouse:acme',
      ats: 'greenhouse',
      atsToken: 'acme',
      boardUrl: 'https://job-boards.greenhouse.io/acme',
    }),
    job({ jobId: '2', boardKey: 'aggregator:m.liepin.com', ats: 'aggregator', atsToken: 'm.liepin.com' }),
    job({ jobId: '3', boardKey: 'html:acme.com/careers', ats: 'html', atsToken: 'acme.com/careers' }),
    job({
      jobId: '4',
      boardKey: 'workday:x/site',
      ats: 'workday',
      atsToken: 'x/site',
      boardUrl: 'https://x.wd1.myworkdayjobs.com/site',
      boardHost: 'x.wd1.myworkdayjobs.com',
    }),
  ]);

  assert.deepEqual(res.created, ['greenhouse:acme', 'workday:x/site']);
  assert.equal(res.skipped.length, 2);
  assert.equal(loadBoards(root).length, 2);

  const wd = loadBoards(root).find((b) => b.key === 'workday:x/site');
  assert.equal(wd.host, 'x.wd1.myworkdayjobs.com');

  fs.rmSync(root, { recursive: true, force: true });
});

test('重复抓取不会新增，且保留首次 addedAt', () => {
  const root = tmpRoot();
  const payload = job({
    boardKey: 'lever:acme',
    ats: 'lever',
    atsToken: 'acme',
    boardUrl: 'https://jobs.lever.co/acme',
  });
  const first = syncBoardsFromJobs(root, [payload]);
  const addedAt = loadBoards(root)[0].addedAt;

  const second = syncBoardsFromJobs(root, [{ ...payload, jobId: '999' }]);
  assert.equal(first.created.length, 1);
  assert.equal(second.created.length, 0);
  assert.equal(second.updated.length, 1);
  assert.equal(loadBoards(root).length, 1);
  assert.equal(loadBoards(root)[0].addedAt, addedAt);

  fs.rmSync(root, { recursive: true, force: true });
});

test('没有 boardKey 的职位被忽略', () => {
  const root = tmpRoot();
  const res = syncBoardsFromJobs(root, [job({ boardKey: null, ats: null, atsToken: null })]);
  assert.equal(res.created.length + res.updated.length + res.skipped.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});