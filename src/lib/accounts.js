'use strict';

const crypto = require('node:crypto');

function cleanLabel(label) {
  const value = String(label || '').trim().replace(/\s+/g, ' ');
  if (!value) throw new Error('Account label is required.');
  if (value.length > 60) throw new Error('Account label must be 60 characters or fewer.');
  return value;
}

function cleanQuota(input = {}) {
  const numberOrNull = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) throw new Error('Quota numbers must be non-negative.');
    return n;
  };

  const usedPercent = numberOrNull(input.usedPercent);
  if (usedPercent !== null && usedPercent > 100) {
    throw new Error('usedPercent must be between 0 and 100.');
  }

  const dateOrNull = (value, field) => {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error(`${field} must be a valid date.`);
    return date.toISOString();
  };

  return {
    plan: String(input.plan || '').trim().slice(0, 60),
    usedPercent,
    allowanceTokens: numberOrNull(input.allowanceTokens),
    extraTokens: numberOrNull(input.extraTokens) || 0,
    resetAt: dateOrNull(input.resetAt, 'resetAt'),
    updatedAt: dateOrNull(input.updatedAt, 'updatedAt') || new Date().toISOString(),
    source: ['manual', 'import', 'official-api'].includes(input.source) ? input.source : 'manual',
  };
}

function createAccount(input = {}) {
  return {
    id: crypto.randomUUID(),
    label: cleanLabel(input.label),
    note: String(input.note || '').trim().slice(0, 200),
    createdAt: new Date().toISOString(),
    quota: cleanQuota(input.quota || {}),
  };
}

function normalizeAccounts(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const accounts = [];

  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const id = /^[a-zA-Z0-9-]{8,80}$/.test(String(item.id || ''))
      ? String(item.id)
      : crypto.randomUUID();
    if (seen.has(id)) continue;
    seen.add(id);
    try {
      accounts.push({
        id,
        label: cleanLabel(item.label),
        note: String(item.note || '').trim().slice(0, 200),
        createdAt: item.createdAt || new Date().toISOString(),
        quota: cleanQuota(item.quota || {}),
      });
    } catch {
      // Skip one malformed imported row instead of losing every account.
    }
  }
  return accounts;
}

/**
 * Validate an imported account list. Unlike normalizeAccounts (which is
 * forgiving when reading our own store), an import must be an array with at
 * least one usable row, or it is rejected instead of wiping the account list.
 */
function validateAccountsImport(value) {
  return validateAccountsImportWithReport(value).accounts;
}

/** Same validation, plus how many rows were dropped as malformed/duplicate. */
function validateAccountsImportWithReport(value) {
  if (!Array.isArray(value)) {
    throw new Error('Import file must be a JSON array of accounts (see examples/quota-import.example.json).');
  }
  const accounts = normalizeAccounts(value);
  if (!accounts.length) throw new Error('Import file contains no usable accounts; nothing was changed.');
  return { accounts, total: value.length, dropped: value.length - accounts.length };
}

function partitionFor(accountId) {
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(String(accountId || ''))) {
    throw new Error('Invalid account id.');
  }
  // Electron persistent partitions isolate cookies/local storage per account.
  return `persist:muse-${accountId}`;
}

module.exports = { cleanLabel, cleanQuota, createAccount, normalizeAccounts, validateAccountsImport, validateAccountsImportWithReport, partitionFor };
