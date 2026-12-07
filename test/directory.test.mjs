import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCsv,
  sampleDirectory,
  rowsToBoards,
  mergeBoards,
  boardUrlFor,
} from '../src/ats/directory.mjs';

test('CSV 解析：引号、逗号、转义引号', () => {
  const csv = `ats_vendor,company_name,board_slug,last_crawled
greenhouse,"Acme, Inc.",acme,2026-08-01
lever,"He said ""hi""",said-hi,2026-08-01
`;
  const rows = parseCsv(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].company_name, 'Acme, Inc.');
  assert.equal(rows[1].company_name, 'He said "hi"');
});

function fakeRows(n = 60) {
  const vendors = ['greenhouse', 'lever', 'ashby'];
  return Array.from({ length: n }, (_, i) => ({
    ats_vendor: vendors[i % 3],
    company_name: `Company ${i}`,
    board_slug: `co-${i}`,
    last_crawled: '2026-08-01',
  }));
}

test('分层抽样：数量、vendor 覆盖、可复现', () => {
  const rows = fakeRows(60);
  const a = sampleDirectory(rows, { total: 12, active: 6, seed: 7 });
  const b = sampleDirectory(rows, { total: 12, active: 6, seed: 7 });

  assert.equal(a.length, 12);
  assert.equal(a.filter((r) => r.status === 'active').length, 6);
  assert.deepEqual(
    a.map((r) => r.board_slug),
    b.map((r) => r.board_slug),
  );

  const vendors = new Set(a.map((r) => r.ats_vendor));
  assert.equal(vendors.size, 3);
});

test('不同 seed 抽到不同样本', () => {
  const rows = fakeRows(60);
  const a = sampleDirectory(rows, { total: 12, active: 6, seed: 1 });
  const b = sampleDirectory(rows, { total: 12, active: 6, seed: 2 });
  assert.notDeepEqual(
    a.map((r) => r.board_slug),
    b.map((r) => r.board_slug),
  );
});

test('过滤无效 vendor / 空字段', () => {
  const rows = [
    ...fakeRows(3),
    { ats_vendor: 'workday', company_name: 'X', board_slug: 'x', last_crawled: '' },
    { ats_vendor: 'greenhouse', company_name: '', board_slug: 'y', last_crawled: '' },
  ];
  const out = sampleDirectory(rows, { total: 10, active: 3 });
  assert.ok(out.every((r) => r.ats_vendor !== 'workday' && r.company_name));
});

test('board URL 拼接', () => {
  assert.equal(boardUrlFor('greenhouse', 'acme'), 'https://job-boards.greenhouse.io/acme');
  assert.equal(boardUrlFor('lever', 'acme'), 'https://jobs.lever.co/acme');
  assert.equal(boardUrlFor('ashby', 'acme'), 'https://jobs.ashbyhq.com/acme');
  assert.equal(boardUrlFor('workday', 'acme'), null);
});

test('rowsToBoards：key / 来源 / 许可', () => {
  const [b] = rowsToBoards([
    {
      ats_vendor: 'greenhouse',
      company_name: 'Acme',
      board_slug: 'acme',
      last_crawled: '2026-08-01',
      status: 'active',
    },
  ]);
  assert.equal(b.key, 'greenhouse:acme');
  assert.equal(b.status, 'active');
  assert.equal(b.source, 'lastroundai');
  assert.equal(b.license, 'CC BY 4.0');
});

test('mergeBoards：已有记录保留 status 和 addedAt', () => {
  const existing = [
    {
      key: 'greenhouse:acme',
      ats: 'greenhouse',
      token: 'acme',
      company: 'Old Name',
      status: 'paused',
      addedAt: '2020-01-01T00:00:00Z',
    },
  ];
  const incoming = rowsToBoards([
    {
      ats_vendor: 'greenhouse',
      company_name: 'New Name',
      board_slug: 'acme',
      last_crawled: '2026-08-01',
      status: 'active',
    },
  ]);

  const { boards, added, skipped } = mergeBoards(existing, incoming);
  assert.equal(added.length, 0);
  assert.equal(skipped.length, 1);
  assert.equal(boards[0].status, 'paused');
  assert.equal(boards[0].addedAt, '2020-01-01T00:00:00Z');
  assert.equal(boards[0].company, 'New Name');
});