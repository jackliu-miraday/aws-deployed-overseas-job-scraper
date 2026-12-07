import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJobCards, normalizeJob, relativeTime } from '../src/linkedin/api.mjs';

const CARD_HTML = `
<div><li>
  <div class="base-card" data-entity-urn="urn:li:jobPosting:4483414166">
    <a class="base-card__full-link" href="https://cn.linkedin.com/jobs/view/x-4483414166">
      <span class="sr-only">全球用户增长实验官</span>
    </a>
    <h3 class="base-search-card__title">全球用户增长实验官（Growth Experiment）</h3>
    <h4 class="base-search-card__subtitle"><a href="/company/mobvoi">出门问问</a></h4>
    <span class="job-search-card__location">北京市</span>
    <time class="job-search-card__listdate" datetime="2026-11-01">2026-11-01</time>
  </div>
</li>
<li>
  <div class="base-card" data-entity-urn="urn:li:jobPosting:4480271137">
    <h3 class="base-search-card__title">海外增长内容运营-飞书</h3>
    <h4 class="base-search-card__subtitle"><a>字节跳动</a></h4>
    <span class="job-search-card__location">中国 北京市</span>
  </div>
</li></div>`;

test('搜索列表 HTML → 卡片', () => {
  const cards = parseJobCards(CARD_HTML);
  assert.equal(cards.length, 2);
  assert.deepEqual(cards[0], {
    jobId: '4483414166',
    title: '全球用户增长实验官（Growth Experiment）',
    company: '出门问问',
    location: '北京市',
    listedAt: '2026-11-01',
    url: 'https://cn.linkedin.com/jobs/view/x-4483414166',
  });
  assert.equal(cards[1].company, '字节跳动');
});

test('OffsiteApply：外链进 applyUrl 并识别 ATS', () => {
  const j = normalizeJob(
    { jobId: '1', title: 't', company: 'Acme', location: 'Beijing' },
    {
      jobPostingId: 1,
      title: 'Platform Engineer',
      formattedLocation: 'Beijing, China',
      listedAt: Date.now() - 3 * 86400e3,
      estimatedNumberOfApplicants: 12,
      jobState: 'LISTED',
      applyMethod: {
        $type: 'com.linkedin.voyager.jobs.OffsiteApply',
        companyApplyUrl: 'https://job-boards.greenhouse.io/acme/jobs/123',
      },
      description: { text: 'JD...' },
    },
  );
  assert.equal(j.ats, 'greenhouse');
  assert.equal(j.atsToken, 'acme');
  assert.equal(j.boardKey, 'greenhouse:acme');
  assert.equal(j.applyUrl, 'https://job-boards.greenhouse.io/acme/jobs/123');
  assert.equal(j.easyApply, false);
  assert.equal(j.applicants, 12);
  assert.equal(j.description, 'JD...');
});

test('ComplexOnsiteApply：站内 Easy Apply，不算外链', () => {
  const j = normalizeJob(
    { jobId: '2', title: 'x', company: 'ByteDance' },
    {
      jobPostingId: 2,
      applyMethod: {
        $type: 'com.linkedin.voyager.jobs.ComplexOnsiteApply',
        companyApplyUrl: 'https://www.linkedin.com/company/6575553',
      },
    },
  );
  assert.equal(j.easyApply, true);
  assert.equal(j.applyUrl, null);
  assert.equal(j.ats, null);
});

test('外链里的 user:pass 会被清掉', () => {
  const j = normalizeJob(
    { jobId: '3', title: 'x', company: 'Huisman' },
    {
      jobPostingId: 3,
      applyMethod: {
        $type: 'com.linkedin.voyager.jobs.OffsiteApply',
        companyApplyUrl: 'http://CWu@huisman-cn.com',
      },
    },
  );
  assert.equal(j.applyUrl, 'http://huisman-cn.com/');
});

test('相对时间', () => {
  assert.match(relativeTime(Date.now() - 3 * 86400e3), /3 天前/);
  assert.equal(relativeTime(null), null);
});