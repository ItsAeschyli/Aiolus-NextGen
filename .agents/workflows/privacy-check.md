---
description: Audit apps/web and apps/api for zero server-side PII, ~1-2 km coordinate quantization, log redaction, and zero client-side API keys.
---

# /privacy-check — Privacy, Coordinate Quantization & Secret Isolation Audit

Run this workflow before any milestone sign-off or release to prove Aeolus's privacy and secret-handling invariants hold across `apps/web/` and `apps/api/`.

## Audit Checklist

1. **Zero Personal Profile Fields in API Payloads, URLs, or Logs**
   - Inspect `apps/web/src/` for all references to `PersonalProfile` and personal sensitivity fields (`ageGroup`, `respiratorySensitivity`, `cardiovascularSensitivity`, `heatSensitivity`, `outdoorExposure`, `homeFloodVulnerability`, `coolingAccess`, `airFiltrationAccess`).
   - Verify these fields are ONLY read/written in on-device browser state (`localStorage` / Zustand / client-side `@aeolus/scoring`) and are NEVER passed to `fetch`, `URLSearchParams`, query strings, request headers, or request bodies sent to `/api/*`.
   - Inspect `apps/api/src/` to confirm no endpoint accepts, validates, stores, or logs personal profile fields.

2. **Coordinate Quantization (~1–2 km Grid)**
   - Verify every point-based endpoint in `apps/api/src/` (e.g., `/api/v1/hazard/point`) snaps incoming `lat`/`lon` using `quantizeCoord` from `@aeolus/shared-types` (default `0.015°` ≈ 1.5 km) BEFORE caching, logging, or forwarding to any upstream provider.
   - Verify no raw user coordinates are persisted to disk, cache keys, or external requests.

3. **Server Log Redaction**
   - Inspect `apps/api/src/logger.ts` and verify Pino redaction paths cover `req.headers.authorization`, `req.headers.cookie`, `*.lat`, `*.lon`, `*.latitude`, `*.longitude`, `*.coordinates`, `*.ip`, `*.apiKey`, and `*.token`.
   - Search `apps/api/src/` for `console.log` / `console.error` calls that could bypass structured Pino redaction.

4. **Zero API Keys or Secrets in `apps/web/`**
   - Scan `apps/web/` for any occurrences of `OWM_API_KEY`, `OPENAQ_API_KEY`, `NASA_FIRMS_MAP_KEY`, `CDSE_CLIENT_ID`, `CDSE_CLIENT_SECRET`, `VITE_*KEY`, `VITE_*SECRET`, or hard-coded provider tokens.
   - Confirm only public basemap style URLs or `/api` proxy routes are referenced by `apps/web/`.

5. **Audit Verdict**
   - Report PASS only if all 4 checks have zero findings. For any finding, list exact file paths and line numbers and block merge until fixed.
