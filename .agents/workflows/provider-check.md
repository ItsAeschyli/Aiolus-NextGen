---
description: Verify external environmental provider adapters against live documentation, contract tests, circuit-breaker behavior, and stale-cache fallback rules.
---

# /provider-check — External Data Provider Documentation & Resilience Verification

Run this workflow whenever adding, modifying, or auditing an external provider adapter in `apps/api/`.

## Steps

1. **Inventory Configured Providers**
   - Read `apps/api/src/config.ts`, `apps/api/src/app.ts` (`/api/v1/status`), and `docs/licensing.md`.
   - List all registered provider adapters:
     - `open-meteo-forecast`
     - `open-meteo-aq`
     - `open-meteo-flood`
     - `mgm-proxy`
     - `owm` (optional)
     - `openaq` (optional)
     - `firms` (optional)
     - `warnings-meteoalarm`
     - `warnings-nws`
     - `warnings-gdacs`

2. **Verify Current Upstream Documentation**
   - For every active adapter, verify endpoint URLs, query parameters, units, forecast horizon limits, rate limits, and attribution/licensing terms against current live documentation via Context7 or web search.
   - Confirm Open-Meteo non-commercial free-tier warnings and attribution requirements match `docs/licensing.md`.
   - Confirm horizon honesty rules (e.g., Air Quality beyond 5 days returns `unavailable_at_horizon`).

3. **Run Adapter Contract & Schema Tests**
   - Run `npm test -w @aeolus/api` and verify Zod response validation rejects malformed upstream payloads cleanly without crashing or leaking stack traces.
   - Confirm coordinates forwarded to providers are snapped via `quantizeCoord` (~1.5 km grid).

4. **Verify Circuit-Breaker & Stale-Fallback Resilience**
   - Verify cache store (`ICacheStore`) tests cover:
     - Fresh hit within `ttlMs`
     - Stale-while-revalidate fallback between `ttlMs` and `maxStaleMs` when an upstream fails
     - Hard expiry beyond `maxStaleMs` returning explicit `availability: "unavailable"` (never fabricated data)
   - Verify provider failures transition `/api/v1/status` health cleanly (`stale` / `degraded` / `down` / `disabled`) and never expose API keys or raw upstream stack traces.

5. **Report Provider Audit Summary**
   - Summarize doc-verification dates, contract test pass status, circuit-breaker/stale-fallback results, and any required adapter updates.
