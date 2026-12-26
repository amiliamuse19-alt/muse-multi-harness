'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { computeQuota, formatTokens, sortByRemaining } = require('../src/lib/quota');

const now = new Date('2026-12-26T12:00:00Z');

test('unknown quota stays unknown instead of becoming a fake zero', () => {
  const q = computeQuota({}, now);
  assert.equal(q.usedPercent, null);
  assert.equal(q.remainingPercent, null);
  assert.equal(q.estimatedRemainingTokens, null);
  assert.equal(q.status, 'unknown');
  assert.equal(q.stale, true);
});

test('remaining tokens include extra tokens', () => {
  const q = computeQuota({
    plan: 'Free',
    usedPercent: 37,
    allowanceTokens: 100_000_000,
    extraTokens: 2_000_000_000,
    resetAt: '2026-12-29T06:48:00Z',
    updatedAt: '2026-12-26T11:00:00Z',
    source: 'manual',
  }, now);
  assert.equal(q.remainingPercent, 63);
  assert.equal(q.estimatedRemainingTokens, 2_063_000_000);
  assert.equal(q.status, 'ok');
  assert.equal(q.stale, false);
});

test('warn and critical thresholds use remaining percent', () => {
  assert.equal(computeQuota({ usedPercent: 85 }, now).status, 'warn');
  assert.equal(computeQuota({ usedPercent: 97 }, now).status, 'critical');
  assert.equal(computeQuota({ usedPercent: 140 }, now).usedPercent, 100);
});

test('snapshots older than 24 hours are stale', () => {
  const q = computeQuota({ usedPercent: 10, updatedAt: '2026-12-25T11:59:00Z' }, now);
  assert.equal(q.stale, true);
});

test('formatTokens uses compact units', () => {
  assert.equal(formatTokens(999), '999');
  assert.equal(formatTokens(1500), '1.5K');
  assert.equal(formatTokens(63_000_000), '63M');
  assert.equal(formatTokens(2_063_000_000), '2.06B');
  assert.equal(formatTokens(null), '—');
});

test('sortByRemaining puts the healthiest account first and unknown last', () => {
  const sorted = sortByRemaining([
    { label: 'unknown', quota: {} },
    { label: 'low', quota: { usedPercent: 90 } },
    { label: 'high', quota: { usedPercent: 10 } },
  ], now);
  assert.deepEqual(sorted.map((a) => a.label), ['high', 'low', 'unknown']);
});

test('regression: snapshot from before a passed reset is expired, not routed by', () => {
  const q = computeQuota(
    { usedPercent: 95, resetAt: '2026-12-25T00:00:00Z', updatedAt: '2026-12-24T00:00:00Z' },
    new Date('2026-12-26T00:00:00Z'),
  );
  assert.equal(q.expired, true);
  assert.equal(q.remainingPercent, null);
  assert.equal(q.status, 'unknown');
  // A snapshot taken after the reset is current again.
  const fresh = computeQuota(
    { usedPercent: 5, resetAt: '2026-12-25T00:00:00Z', updatedAt: '2026-12-26T00:00:00Z' },
    new Date('2026-12-26T01:00:00Z'),
  );
  assert.equal(fresh.expired, false);
  assert.equal(fresh.remainingPercent, 95);
});
