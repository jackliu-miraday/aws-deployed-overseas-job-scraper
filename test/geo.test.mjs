import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyJobLocation } from '../src/geo/classify-location.mjs';

test('Hong Kong, China must be OVERSEAS_HMT (A_CORE_OVERSEAS), never DOMESTIC_CN', () => {
  const res = classifyJobLocation({ location: 'Hong Kong, China', title: 'Account Executive' });
  assert.equal(res.geoClass, 'OVERSEAS_HMT');
  assert.equal(res.tier, 'A_CORE_OVERSEAS');
  assert.equal(res.isOverseas, true);
  assert.deepEqual(res.countries, ['HK']);
  assert.deepEqual(res.focusRegions, ['港澳台']);
});

test('Taiwan and Macau count as OVERSEAS_HMT', () => {
  const tw = classifyJobLocation({ location: 'Taipei, Taiwan', title: 'Field Engineer' });
  assert.equal(tw.geoClass, 'OVERSEAS_HMT');
  assert.equal(tw.tier, 'A_CORE_OVERSEAS');
  assert.deepEqual(tw.countries, ['TW']);

  const mo = classifyJobLocation({ location: 'Macao SAR', title: 'Operations Manager' });
  assert.equal(mo.geoClass, 'OVERSEAS_HMT');
  assert.deepEqual(mo.countries, ['MO']);
});

test('CA disambiguation: San Jose, CA -> US vs Toronto, Canada -> CA', () => {
  const sj = classifyJobLocation({ location: 'San Jose, CA', title: 'Software Engineer' });
  assert.equal(sj.tier, 'A_CORE_OVERSEAS');
  assert.deepEqual(sj.countries, ['US']);
  assert.deepEqual(sj.focusRegions, ['北美']);

  const tor = classifyJobLocation({ location: 'Toronto, ON, Canada', title: 'Sales Manager' });
  assert.deepEqual(tor.countries, ['CA']);
  assert.deepEqual(tor.focusRegions, ['北美']);
});

test('IN disambiguation: Indianapolis, IN -> US vs Bengaluru, India -> IN', () => {
  const indy = classifyJobLocation({ location: 'Indianapolis, IN', title: 'Logistics Lead' });
  assert.deepEqual(indy.countries, ['US']);

  const blr = classifyJobLocation({ location: 'Bengaluru, India', title: 'Android Developer' });
  assert.deepEqual(blr.countries, ['IN']);
});

test('Q3 B-tier: English Global Remote and Mainland Base Expat', () => {
  const gr = classifyJobLocation({ location: 'Remote', title: 'Senior Product Manager' });
  assert.equal(gr.tier, 'B_EXT_OVERSEAS');
  assert.equal(gr.isOverseas, true);

  const expat = classifyJobLocation({
    location: 'Shenzhen, China',
    title: '海外区域交付经理（常驻海外）',
  });
  assert.equal(expat.tier, 'B_EXT_OVERSEAS');
  assert.equal(expat.isOverseas, true);
});

test('Q3 Reject: Mainland domestic roles and China-only remote', () => {
  const dom = classifyJobLocation({ location: 'Hangzhou, China', title: '亚马逊跨境电商运营' });
  assert.equal(dom.tier, 'REJECT_DOMESTIC');
  assert.equal(dom.isOverseas, false);

  const cnRemote = classifyJobLocation({ location: 'Remote, China', title: '前端工程师（中国远程）' });
  assert.equal(cnRemote.tier, 'REJECT_DOMESTIC');
  assert.equal(cnRemote.isOverseas, false);
});
