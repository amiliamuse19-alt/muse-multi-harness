# Quota display: what is real and what is not

The quota cards show a **snapshot**, not a live feed.

## Why

As of v0.1 (2026-12-26) there is no documented official Muse API that a
third-party desktop app can call to read another account's subscription usage.
Scraping the Muse web UI or reusing session cookies outside the official
page would be fragile and could put accounts at risk, so this project does
neither.

## How a snapshot gets in

1. **Manual**: read the usage Muse shows you, type it into the quota editor.
2. **Import**: load a JSON file matching `examples/quota-import.example.json`.
3. **Future**: if Meta ships an official API/OAuth flow, a provider can fill
   the same fields with `source: "official-api"` and the UI needs no change.

## Display rules (enforced by tests)

- Unknown values stay unknown. An empty `usedPercent` renders as
  「額度未知」, never as 0% or 100%.
- Remaining tokens are an **estimate**:
  `allowanceTokens × remaining% + extraTokens`, shown only when both inputs
  exist.
- Status thresholds: remaining ≤ 20% → warn, ≤ 5% → critical.
- A snapshot older than 24 hours is labelled possibly stale.
- Sorting by remaining quota puts unknown accounts last.

## What the numbers mean

`usedPercent` is usage against the current cycle allowance as Muse reports
it. `allowanceTokens` is that cycle's total if you know it; leave it empty if
you only know the percentage. `extraTokens` is any non-expiring top-up
balance. `resetAt` is when the cycle allowance refreshes.
