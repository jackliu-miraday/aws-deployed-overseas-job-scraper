import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGraphqlJob } from '../src/jobstreet/graphql-client.mjs';

const SITE = { country: 'MY', baseUrl: 'https://my.jobstreet.com', fallbackLoc: 'Malaysia' };

test('GraphQL job -> 统一字段', () => {
  const item = normalizeGraphqlJob(
    {
      id: 95981892,
      title: 'Cloud Service Engineer (Fresh Graduate Opportunity)',
      advertiser: { name: 'Huawei Technologies (Malaysia) Sdn. Bhd' },
      location: { countryCode: 'MY', displayName: { text: 'Kuala Lumpur' } },
      listedAt: { dateTimeUtc: '2026-11-19T00:51:42.000Z', label: '18d ago' },
    },
    SITE,
  );
  assert.equal(item.jobId, '95981892');
  assert.equal(item.title, 'Cloud Service Engineer (Fresh Graduate Opportunity)');
  assert.equal(item.employer, 'Huawei Technologies (Malaysia) Sdn. Bhd');
  assert.equal(item.location, 'Kuala Lumpur, MY');
  assert.equal(item.country, 'MY');
  assert.equal(item.url, 'https://my.jobstreet.com/job/95981892');
  assert.equal(item.postedAt, '2026-11-19T00:51:42.000Z');
});

test('GraphQL job 缺字段时的兜底', () => {
  const item = normalizeGraphqlJob({ id: '1', title: 'X', organisation: { name: 'Acme' } }, SITE);
  assert.equal(item.employer, 'Acme');
  assert.equal(item.location, 'Malaysia');
  assert.equal(item.postedAt, '');
  assert.equal(item.url, 'https://my.jobstreet.com/job/1');
});
