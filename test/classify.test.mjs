import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBoard, classifyAts } from '../src/ats/classify.mjs';

test('LinkedIn 站内链接不算 ATS', () => {
  assert.equal(parseBoard('https://www.linkedin.com/jobs/view/4483414166'), null);
  assert.equal(classifyAts('https://cn.linkedin.com/jobs/view/x'), null);
});

test('Greenhouse：职位页 / 看板 / embed', () => {
  assert.deepEqual(
    pick(parseBoard('https://job-boards.greenhouse.io/vercel/jobs/6231864004')),
    { ats: 'greenhouse', token: 'vercel' },
  );
  assert.deepEqual(
    pick(parseBoard('https://boards.greenhouse.io/vercel')),
    { ats: 'greenhouse', token: 'vercel' },
  );
  assert.deepEqual(
    pick(parseBoard('https://greenhouse.io/embed/job_board?for=acme&token=abc')),
    { ats: 'greenhouse', token: 'acme' },
  );
});

test('Lever / Ashby / SmartRecruiters', () => {
  assert.deepEqual(pick(parseBoard('https://jobs.lever.co/leverdemo/abc-123')), {
    ats: 'lever',
    token: 'leverdemo',
  });
  assert.deepEqual(pick(parseBoard('https://jobs.ashbyhq.com/ramp/34413f8d-26bf')), {
    ats: 'ashby',
    token: 'ramp',
  });
  assert.deepEqual(
    pick(parseBoard('https://jobs.smartrecruiters.com/BoschGroup/744000162835320')),
    { ats: 'smartrecruiters', token: 'BoschGroup' },
  );
});

test('Workable / Recruitee / Personio / Breezy', () => {
  assert.deepEqual(pick(parseBoard('https://apply.workable.com/netguru/j/8E4B849440')), {
    ats: 'workable',
    token: 'netguru',
  });
  assert.deepEqual(pick(parseBoard('https://netguru.workable.com/j/ABC')), {
    ats: 'workable',
    token: 'netguru',
  });
  assert.deepEqual(pick(parseBoard('https://acme.recruitee.com/o/engineer')), {
    ats: 'recruitee',
    token: 'acme',
  });
  assert.deepEqual(pick(parseBoard('https://acme.jobs.personio.de/job/2885178')), {
    ats: 'personio',
    token: 'acme',
  });
  assert.deepEqual(pick(parseBoard('https://acme.breezy.hr/p/abc')), {
    ats: 'breezy',
    token: 'acme',
  });
});

test('Workday：token 是 tenant/site', () => {
  const b = parseBoard(
    'https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/job/US-CA/SWE_JR1',
  );
  assert.equal(b.ats, 'workday');
  assert.equal(b.token, 'nvidia/NVIDIAExternalCareerSite');
  assert.equal(b.host, 'nvidia.wd5.myworkdayjobs.com');
});

test('Teamtailor 归入 HTML 启发式', () => {
  const b = parseBoard('https://acme.teamtailor.com/jobs/123');
  assert.equal(b.ats, 'html');
  assert.equal(b.boardUrl, 'https://acme.teamtailor.com/jobs');
});

test('Comeet', () => {
  assert.deepEqual(pick(parseBoard('https://www.comeet.com/jobs/vastdata/43.001/bdm/1F.474')), {
    ats: 'comeet',
    token: 'vastdata',
  });
});

test('聚合站（猎聘）单独归类，不当作 ATS 监控', () => {
  assert.deepEqual(pick(parseBoard('https://m.liepin.com/job/1977435935.shtml')), {
    ats: 'aggregator',
    token: 'm.liepin.com',
  });
});

test('未知公司官网兜底为 html，token 带路径避免同站碰撞', () => {
  assert.deepEqual(pick(parseBoard('https://acme.com/careers/eng-123')), {
    ats: 'html',
    token: 'acme.com/careers/eng-123',
  });
});

test('LinkedIn 跳转包装 ?url= 会解出目标', () => {
  const wrapped =
    'https://www.linkedin.com/redir/redirect?url=' +
    encodeURIComponent('https://jobs.lever.co/acme/xyz');
  assert.deepEqual(pick(parseBoard(wrapped)), { ats: 'lever', token: 'acme' });
});

function pick(b) {
  return { ats: b.ats, token: b.token };
}