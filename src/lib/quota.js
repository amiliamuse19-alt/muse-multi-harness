(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MuseQuota = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  function finiteOrNull(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function clampPercent(value) {
    const n = finiteOrNull(value);
    if (n === null) return null;
    return Math.min(100, Math.max(0, n));
  }

  /**
   * Compute a display-ready quota view from one manually/imported snapshot.
   * This never invents a live value: unknown input stays unknown.
   */
  function computeQuota(quota, now = new Date()) {
    const q = quota && typeof quota === 'object' ? quota : {};
    const usedPercent = clampPercent(q.usedPercent);
    const allowanceTokens = finiteOrNull(q.allowanceTokens);
    const extraTokens = finiteOrNull(q.extraTokens) || 0;
    const resetAt = q.resetAt ? new Date(q.resetAt) : null;
    const updatedAt = q.updatedAt ? new Date(q.updatedAt) : null;
    const validReset = resetAt && !Number.isNaN(resetAt.getTime()) ? resetAt : null;
    const validUpdated = updatedAt && !Number.isNaN(updatedAt.getTime()) ? updatedAt : null;

    // A snapshot taken before a reset that has already passed describes the
    // previous cycle. Treat it as expired/unknown instead of routing by it.
    const expired = Boolean(
      validReset && validReset.getTime() <= now.getTime()
      && (!validUpdated || validUpdated.getTime() < validReset.getTime()),
    );
    const effectiveUsed = expired ? null : usedPercent;
    const remainingPercent = effectiveUsed === null ? null : 100 - effectiveUsed;
    const estimatedRemainingTokens =
      effectiveUsed === null || allowanceTokens === null
        ? null
        : Math.round((allowanceTokens * remainingPercent) / 100) + Math.max(0, extraTokens);

    let status = 'unknown';
    if (remainingPercent !== null) {
      if (remainingPercent <= 5) status = 'critical';
      else if (remainingPercent <= 20) status = 'warn';
      else status = 'ok';
    }

    const ageHours = validUpdated ? (now.getTime() - validUpdated.getTime()) / 36e5 : null;
    const stale = expired || ageHours === null ? true : ageHours > 24;
    const hoursToReset = validReset ? (validReset.getTime() - now.getTime()) / 36e5 : null;

    return {
      plan: typeof q.plan === 'string' && q.plan.trim() ? q.plan.trim() : 'Unknown plan',
      usedPercent: effectiveUsed,
      expired,
      remainingPercent,
      allowanceTokens,
      extraTokens: Math.max(0, extraTokens),
      estimatedRemainingTokens,
      resetAt: validReset ? validReset.toISOString() : null,
      updatedAt: validUpdated ? validUpdated.toISOString() : null,
      source: typeof q.source === 'string' && q.source.trim() ? q.source.trim() : 'manual',
      status,
      stale,
      ageHours,
      hoursToReset,
    };
  }

  function formatTokens(value) {
    const n = finiteOrNull(value);
    if (n === null) return '—';
    if (Math.abs(n) >= 1e9) return `${trimZero(n / 1e9)}B`;
    if (Math.abs(n) >= 1e6) return `${trimZero(n / 1e6)}M`;
    if (Math.abs(n) >= 1e3) return `${trimZero(n / 1e3)}K`;
    return String(Math.round(n));
  }

  function trimZero(n) {
    return Number(n.toFixed(2)).toString();
  }

  function sortByRemaining(accounts, now = new Date()) {
    return [...accounts].sort((a, b) => {
      const qa = computeQuota(a.quota, now).remainingPercent;
      const qb = computeQuota(b.quota, now).remainingPercent;
      if (qa === null && qb === null) return String(a.label).localeCompare(String(b.label));
      if (qa === null) return 1;
      if (qb === null) return -1;
      return qb - qa;
    });
  }

  return { computeQuota, formatTokens, sortByRemaining, clampPercent };
});
