import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeGreenhouse,
  normalizeLever,
  normalizeAshby,
  normalizeSmartRecruiters,
  normalizeWorkable,
  normalizeRecruitee,
  normalizePersonio,
  normalizeBreezy,
  normalizeWorkday,
  normalizeHtml,
} from '../src/ats/providers.mjs';

test('Greenhouse 归一', () => {
  const jobs = normalizeGreenhouse({
    jobs: [
      {
        id: 6231864004,
        title: ' Software Engineer  ',
        absolute_url: 'https://job-boards.greenhouse.io/vercel/jobs/6231864004',
        location: { name: 'Remote - Germany' },
        departments: [{ name: 'Engineering' }],
        updated_at: '2026-11-01T00:00:00Z',
      },
    ],
  });
  assert.deepEqual(jobs[0], {
    id: '6231864004',
    title: 'Software Engineer',
    location: 'Remote - Germany',
    department: 'Engineering',
    url: 'https://job-boards.greenhouse.io/vercel/jobs/6231864004',
    updatedAt: '2026-11-01T00:00:00Z',
    postedLabel: null,
  });
});

test('Lever 归一（数组 / {} 两种形态）', () => {
  const row = {
    id: 'abc',
    text: 'Sales Engineer',
    hostedUrl: 'https://jobs.lever.co/leverdemo/abc',
    categories: { location: 'London', department: 'Sales' },
    createdAt: 1790000000000,
  };
  assert.equal(normalizeLever([row])[0].title, 'Sales Engineer');
  assert.equal(normalizeLever({ postings: [row] })[0].id, 'abc');
  assert.equal(normalizeLever([row])[0].updatedAt, new Date(1790000000000).toISOString());
});

test('Ashby 归一', () => {
  const jobs = normalizeAshby({
    jobs: [
      {
        id: '34413f8d',
        title: 'Software Engineer, Security',
        location: 'New York, NY (HQ)',
        department: 'Engineering',
        jobUrl: 'https://jobs.ashbyhq.com/ramp/34413f8d',
      },
    ],
  });
  assert.equal(jobs[0].id, '34413f8d');
  assert.equal(jobs[0].department, 'Engineering');
});

test('SmartRecruiters 归一：URL 用 token 拼', () => {
  const jobs = normalizeSmartRecruiters(
    {
      content: [
        {
          id: '744000162835320',
          name: 'Purchasing Quality Manager',
          location: { city: 'Stuttgart', country: 'de' },
          department: { label: 'Purchasing' },
          releasedDate: '2026-10-01T00:00:00Z',
        },
      ],
    },
    'BoschGroup',
  );
  assert.equal(jobs[0].url, 'https://jobs.smartrecruiters.com/BoschGroup/744000162835320');
  assert.equal(jobs[0].location, 'Stuttgart, de');
});

test('Workable 归一', () => {
  const jobs = normalizeWorkable({
    jobs: [
      {
        shortcode: '8E4B849440',
        title: '(Senior) Golang Developer',
        url: 'https://apply.workable.com/j/8E4B849440',
        location: { city: 'Remote', country: 'Poland' },
        department: 'Engineering',
        published_on: '2026-03-11',
      },
    ],
  });
  assert.equal(jobs[0].id, '8E4B849440');
  assert.equal(jobs[0].location, 'Remote, Poland');
  assert.equal(jobs[0].postedLabel, '2026-03-11');
});

test('Recruitee 归一', () => {
  const jobs = normalizeRecruitee({
    offers: [
      {
        id: 123,
        title: 'Backend Engineer',
        careers_url: 'https://acme.recruitee.com/o/backend',
        city: 'Berlin',
        country_code: 'DE',
        department: 'R&D',
      },
    ],
  });
  assert.equal(jobs[0].id, '123');
  assert.equal(jobs[0].location, 'Berlin, DE');
});

test('Personio XML 归一', () => {
  const xml = `<?xml version="1.0"?><workzag-jobs>
    <position>
      <id>2885178</id>
      <office>Berlin</office>
      <department>Go to Market</department>
      <name>Business Development Representative</name>
    </position>
  </workzag-jobs>`;
  const jobs = normalizePersonio(xml, 'personio.de');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].id, '2885178');
  assert.equal(jobs[0].url, 'https://personio.jobs.personio.de/job/2885178');
});

test('Breezy 归一', () => {
  const jobs = normalizeBreezy([
    { _id: 'x1', name: 'Designer', url: 'https://acme.breezy.hr/p/x1', location: { name: 'Remote' } },
  ]);
  assert.equal(jobs[0].id, 'x1');
  assert.equal(jobs[0].location, 'Remote');
});

test('Workday 归一：URL 用 host/site 拼', () => {
  const jobs = normalizeWorkday(
    {
      total: 2000,
      jobPostings: [
        {
          title: 'Senior Trainer',
          externalPath: '/job/Israel-Tel-Aviv/Senior-Trainer_JR2030101',
          locationsText: '3 Locations',
          postedOn: 'Posted Today',
        },
      ],
    },
    { host: 'nvidia.wd5.myworkdayjobs.com', site: 'NVIDIAExternalCareerSite' },
  );
  assert.equal(
    jobs[0].url,
    'https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/Israel-Tel-Aviv/Senior-Trainer_JR2030101',
  );
  assert.equal(jobs[0].postedLabel, 'Posted Today');
});

test('HTML 启发式只留职位链接', () => {
  const html = `
    <a href="/careers/engineer-1">Engineer</a>
    <a href="/about">About us</a>
    <a href="https://acme.com/jobs/42">Product Manager</a>`;
  const jobs = normalizeHtml(html, 'https://acme.com/careers/');
  assert.equal(jobs.length, 2);
  assert.deepEqual(
    jobs.map((j) => j.title),
    ['Engineer', 'Product Manager'],
  );
});