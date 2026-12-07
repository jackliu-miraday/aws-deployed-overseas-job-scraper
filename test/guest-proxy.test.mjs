import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGuestSearchUrl, parseGuestJobDetailHtml, parseRetryAfterSec } from '../src/linkedin/guest-proxy.mjs';

test('parseRetryAfterSec handles numeric and fallback values', () => {
  assert.equal(parseRetryAfterSec({ 'retry-after': '42' }, 60), 42);
  assert.equal(parseRetryAfterSec({}, 60), 60);
});

test('buildGuestSearchUrl builds f_C + location + f_TPR cleanly', () => {
  const u = buildGuestSearchUrl({ companyId: '18505053', location: 'United States', fTpr: 'r259200', start: 10 });
  assert.ok(u.includes('f_C=18505053'));
  assert.ok(u.includes('location=United+States'));
  assert.ok(u.includes('f_TPR=r259200'));
  assert.ok(u.includes('start=10'));
});

test('parseGuestJobDetailHtml extracts title, location, and applyUrl', () => {
  const html = `
    <h1 class="top-card-layout__title">Senior Engineer</h1>
    <span class="topcard__flavor topcard__flavor--bullet">Singapore</span>
    <a class="apply-button" href="https://jobs.ashbyhq.com/hoyoverse/123">Apply</a>
  `;
  const res = parseGuestJobDetailHtml(html, '999');
  assert.equal(res.title, 'Senior Engineer');
  assert.equal(res.location, 'Singapore');
  assert.equal(res.applyUrl, 'https://jobs.ashbyhq.com/hoyoverse/123');
});
