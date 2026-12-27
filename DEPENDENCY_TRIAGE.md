# CommerceX Dependency, SBOM, and License Triage

## Current tooling and app audit status, 26 Dec 2026

The repository-root tooling lock now resolves `vitest@5.1.2` and
`vite@8.4.5`. A fresh public-registry `npm audit --package-lock-only --json`
reported **0 findings** for that lock (SHA-256
`c80c738515dd09da27795d4bdcb91c6db1564464a47e4c083601c2f27d66fd68`).
The root audit artifact from hosted [run 51929654558](https://github.com/imtarget05/CommerceX/actions/runs/51929654558)
also reports zero and has SHA-256
`cc68249c983ef11bd8c8dbe3dec028e318b017a6bc0c23ad9a36103d8f299443`,
matching the fresh local audit JSON. The earlier root-tooling 3 moderate and
3 critical counts below are historical findings from an older lock snapshot.
The current app production-lock audit still reports **5 moderate, 0 high,
0 critical** across Rushstack, `ajv` and `semver`. G06 remains open; a clean
root tooling audit does not resolve the app findings or the `tar` range mismatch.

## npm audit status (production workspace)

| Scope | Moderate | High | Critical | Exit code |
|-------|----------|------|----------|-----------|
| Production (`--omit=dev`) | 5 | 0 | 0 | 1 |
| Full tree | 29 | 0 | 0 | 1 |

No high or critical advisories. The production dependency graph includes the
affected `ajv`, `semver`, and `glob` versions through Medusa dependencies;
their presence cannot be dismissed as dev-only. Exploit reachability through
the running application has not been established.

## Vulnerable production paths

| Advisory | Package | Via | Status |
|----------|---------|-----|--------|
| GHSA-2g4f-4pwh-qvx6 | `ajv@8.13.0` | `@rushstack/node-core-library@5.13.0 > @rushstack/terminal@0.15.2 > @rushstack/ts-command-line@4.23.7` → Umzug → Medusa CLI/ORM | Monitored; no compatible fix without upgrading `@rushstack/*` |
| GHSA-rfgr-cjwv-66j6 | `semver@7.5.4` | Same Rushstack chain | Monitored; no compatible fix |
| (glob range discrepancy) | `glob@7.2.3` | `@medusajs/medusa > yalc > npm-packlist` | Advisory range `>=14.0.0,<14.0.6`; installed `7.2.3` outside range; likely false positive |

## `tar@8.0.2` override

`@mapbox/node-pre-gyp@2.0.3` (latest) still declares `tar ^7.4.0`. The `tar@8.0.2` override removes the high tar advisory but sits outside the declared range. Isolated `tar@8.0.2` audits clean (0 advisories); isolated `tar@7.5.24` reports 1 HIGH. Downgrading is not safe. No compatible remediation exists without an upstream `@mapbox/node-pre-gyp` release accepting `tar@8.x`.

## `npm audit fix` safety

`npm audit fix --dry-run` would remove `@typescript-eslint/*`, `@types/*`, `@babel/*`, `@turbo/darwin-arm64`, etc. — breaks TypeScript build and lint. **Not applied.**

## SBOM

CycloneDX SBOM generated at `app/SBOM.cdx.json`: 1,324 components, 0 missing license fields after the latest fix. Ten components previously lacked license fields; all resolved.

## Third-party license inventory

- `THIRD_PARTY_NOTICES.md` — aggregated notices
- `THIRD_PARTY_LICENSES/` — per-package license texts
- `THIRD_PARTY_NO_LOCAL_LICENSE_FILE.csv` — packages without local LICENSE file (reviewed, MIT/Apache/ISC compatible)
- `THIRD_PARTY_OPTIONAL_PLATFORM_LICENSES.csv` — optional platform components

## Payment simulator disclosure

All CommerceX payment flows use `pp_payment-simulator_payment-simulator` as the provider ID. No real payment processor (Stripe, PayPal, etc.) is integrated. Refund/capture flows are simulated locally; external PSP behavior is not claimed.

## tar override and `npm ls` mismatch

`npm ls tar` reports `tar@8.0.2 invalid: "^7.4.0" from node_modules/@mapbox/node-pre-gyp`. This is expected: the override deliberately uses `tar@8.0.2` to avoid the high advisory, accepting the range mismatch as a documented trade-off.

## Isolated Rushstack override attempt, 26 Dec 2026

The archived public lockfile still resolves `@rushstack/node-core-library@5.13.0` through `@rushstack/terminal@0.15.2`. In a disposable source export, setting npm overrides to `@rushstack/terminal@0.24.12` and `@rushstack/node-core-library@5.26.0` followed by `npm install --package-lock-only --offline` left the old lock entries unchanged. Removing those entries and reinstalling with `--force` caused the Rushstack packages to disappear from `npm ls` even though Umzug retained its declared `@rushstack/ts-command-line` dependency. A TypeScript check passed, but the dependency graph was not valid evidence of a compatible fix. No override or lockfile change was applied to the release. Keep G06 open and require a clean `npm ci`, `npm ls --all`, audit, backend tests and SBOM regeneration before accepting a future upgrade.

## Rechecked tar compatibility on 26 Dec 2026

The npm registry still reports `@mapbox/node-pre-gyp@2.0.3` as its latest version with `tar ^7.4.0`. A disposable install pinned `tar@7.5.24` directly and `npm ls tar --all` confirmed the declared range. TypeScript, 236 backend tests and the backend/frontend build passed. Current npm audit nevertheless reports **one high tar finding**, including [GHSA-9239-v992-p74f](https://github.com/advisories/GHSA-9239-v992-p74f), whose affected range is `<8.0.0`. The unchanged public lockfile with `tar@8.0.2` reports 11 moderate, zero high/critical. The compatible tar 7 experiment was discarded. Keep the existing tar 8 override and record its upstream range mismatch until node-pre-gyp provides a compatible declaration or an independently tested replacement exists.

## Medusa 2.25.5 patch evaluation, 26 Dec 2026

The current checked-in manifests and lockfile now pin the official Medusa package set to `2.25.5`. [Medusa v2.25.4 release notes](https://github.com/medusajs/medusa/releases/tag/v2.25.4) state that versions before 2.25.4 were affected by a query-string denial-of-service issue. The upgrade keeps the application on Medusa and does not modify upstream source.

A disposable clean lock resolution and `npm ci` completed. `npm audit --package-lock-only --omit=dev --json` and the full lock audit each report **5 moderate, 0 high, 0 critical**, down from 11 production moderate in the prior lock snapshot. All 5 remaining records are the Rushstack/`ajv`/`semver` chain; G06 remains open. The disposable install passed 25 backend suites and 236 tests plus `npm run build` for backend and frontend. `npm ls tar --all` still reports the known `tar@8.0.2` override outside `@mapbox/node-pre-gyp`'s declared range. The patch does not resolve that compatibility debt.

The regenerated CycloneDX 1.7 app SBOM has 1,324 package/version identities and 1,325 dependency records. The lock verifier covers 3,261 dependency edges; the optional-platform license verifier matches 82 exact metadata labels. Four Medusa admin packages still lack archive-local license declarations. Their SBOM MIT labels are tied to the exact `2.25.5` archive integrity and the versioned source-root license, whose Enterprise exclusions still require artifact-level legal review. The old 2.25.0 investigation remains historical; G10 is partial. Hosted CI on this commit is required before declaring the patch accepted.

Hosted [CommerceX CI run 51915020839](https://github.com/imtarget05/CommerceX/actions/runs/51915020839) found six implicit-any callback errors in the seed script after the Medusa patch. The script now annotates the option and category shapes used by those callbacks. In the same disposable clean install, `npm exec tsc -- --noEmit -p apps/backend/tsconfig.json` passed and all 236 backend unit tests passed again. The hosted supply-chain job still failed at the strict npm audit; the five remaining moderate records were not suppressed. A new hosted run is required to verify the type fix.

The first hosted patch run failed TypeScript validation; the follow-up fixed six inferred callback types. [Run 51915251951](https://github.com/imtarget05/CommerceX/actions/runs/51915251951) then passed typecheck but failed the frontend build because npm placed transitive `@medusajs/cloud` under `@medusajs/medusa/node_modules`, leaving the generated admin entry unable to resolve `@medusajs/cloud/admin`. The backend now declares the matching `@medusajs/cloud@2.25.5` directly. A fresh disposable `npm ci`, `npm --workspace @dtc/backend run build`, TypeScript check and 236 backend tests passed with that manifest and lock. The refreshed SBOM still has 1,324 identities and now covers 3,262 lock-declared dependency edges. Hosted verification of this correction is pending. The five moderate audit records remain enforced.

Hosted [run 51915665300](https://github.com/imtarget05/CommerceX/actions/runs/51915665300) for commit `9fa387f` completed with the backend job **success** after clean install, typecheck, unit tests and admin/backend build. The SBOM source/version verifier and all three SBOM artifact uploads succeeded. The supply-chain job failed only at the strict app npm audit, so the overall workflow remains red. This accepts the Medusa patch's build compatibility evidence but does not close G06 or G10.

## Isolated Rushstack override check, 26 Dec 2026

A disposable copy of the current app added a scoped override under `@rushstack/node-core-library` for `ajv@8.20.0` and `semver@7.8.6`. Regenerating a lockfile from scratch and running `npm ci --ignore-scripts` succeeded; `npm audit --package-lock-only --omit=dev` then reported zero findings. However, `npm ls @rushstack/node-core-library ajv semver --all` exited `ELSPROBLEMS` and marked both `ajv@8.20.0` and `semver@7.8.6` invalid against the Rushstack 5.13.0 declared `~8.13.0` and `~7.5.4` ranges. The existing `umzug@3.8.2` requires `@rushstack/ts-command-line ^4.12.2`; the resolved `4.23.7` pins `@rushstack/terminal@0.15.2`, which pins `@rushstack/node-core-library@5.13.0`. Newer Rushstack command-line 5.x is outside Umzug's range. This was an audit-only override experiment, not proof of runtime compatibility. The override and disposable lockfile were **not** shipped; the current release retains five moderate findings and its strict audit failure.

## Scoped Rushstack remediation, 27 Dec 2026

The app now overrides `@rushstack/node-core-library` to 5.26.0 and its nested
`semver` to 7.8.6. A disposable install from the minimal lockfile change
passed `npm ci --ignore-scripts`, 236 backend unit tests, TypeScript checking
and the Medusa backend/frontend build. Both full and production `npm audit`
returned zero findings. The refreshed app SBOM covers 1,319 exact
package/version identities and 3,252 lock-declared edges; license and
optional platform checks passed. The refreshed license inventory covers 1,583
lock entries with zero missing nonoptional package manifests. These tests use
the local payment simulator.

`npm ls @rushstack/node-core-library ajv semver --all` still exits
`ELSPROBLEMS`: terminal 0.15.2 declares core-library 5.13.0, and core-library
5.26.0 declares `semver ~7.7.4`. The scoped override intentionally crosses
those declared ranges, as does the existing `tar@8.0.2` override under
`@mapbox/node-pre-gyp`. The clean audit is a vulnerability result, not proof
of package-author compatibility. Keep G06 PARTIAL until upstream ranges are
compatible or a supported replacement passes the same tests. Hosted CI must
verify this commit independently.

Hosted [run 52032603388](https://github.com/imtarget05/CommerceX/actions/runs/52032603388)
passed supply-chain audit and SBOM verification, finance-journal and the public
browser demo. The backend job stopped in the license inventory test because
that test still hard-coded 1,587 package entries while the patched lock has
1,583. The test now derives exact package paths from the current lock and
continues to reject missing SBOM labels, review-needed rows and nonoptional
missing manifests. The focused test passed locally; a new hosted run is needed
for the full backend result.

Hosted [run 52032875307](https://github.com/imtarget05/CommerceX/actions/runs/52032875307)
for commit `0b343df` completed **success** in all four jobs: backend, finance-journal,
supply-chain and public-demo-browser. The supply-chain job passed its strict
full npm audit, SBOM source/version/edge checks and uploads. This independently
confirms the patched lock installs and the repository tests pass on the runner.
The upstream declared-range mismatches above remain and keep G06 PARTIAL.
