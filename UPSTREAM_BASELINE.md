# Upstream Baseline

Primary foundation: [Medusa](https://github.com/medusajs/medusa). Historical local source checkout `../.upstream/medusa` was recorded at commit `2f8579b67864da49ca9d0e5fbaf3510b5ce01315`, branch `develop`, with a clean worktree at that earlier review; a current filesystem recheck did not find that checkout, so its source comparisons are historical evidence. The repository root LICENSE applies MIT except for Enterprise Edition materials listed in `ENTERPRISE-LICENSE.md`. Do not describe CommerceX as not using or including Enterprise Edition packages: `app/package-lock.json` includes `@medusajs/audit`, `@medusajs/auth-oidc`, and `@medusajs/rbac` at `2.25.0`, and their installed package LICENSE files identify Enterprise Edition terms. Their exact distribution/runtime use and applicable commercial authorization have not been established here; no permission or legal conclusion is claimed.

The upstream's inventory module has `packages/modules/inventory/src/services/inventory-module.ts`, which validates availability and creates reservation items. Its `packages/core/core-flows/src/reservation/steps/create-reservations.ts` wraps inventory reservation creation in the Locking module. This is the reusable upstream behavior; do not claim it as original work.

The pinned `create-medusa-app` source identifies `https://github.com/medusajs/dtc-starter` as its default project repository. The exact starter revision used to create CommerceX is unknown. A historical private worktree recorded an initial commit containing both starter files and local checkout/idempotency extensions, but that commit is absent from this public source snapshot. The current GitHub history therefore cannot establish a clean original starter baseline.

The upstream Medusa checkout itself was not installed or run as a standalone baseline. The local Docker daemon is reachable, but this review did not launch or alter a container or database. Existing CommerceX application and extension evidence is recorded separately in `EVIDENCE.md`; it does not substitute for an upstream-only baseline or resolve package licensing. No new compatibility claim is made by this document.

## Current DTC starter backend comparison, 2026-12-27

The official `medusajs/dtc-starter` snapshot at
`2d111f3161e210a6d2fa807044d1ec0200cf665e` was cloned read-only into
temporary storage. [`scripts/compare-dtc-starter-backend.py`](scripts/compare-dtc-starter-backend.py)
produced the [tracked backend hash manifest](docs/provenance/dtc-starter-backend-2d111f3.json).
The CommerceX side is pinned to `3a079e6d1c00b47ebac4fc8eef888cd45aba2a85`,
so the manifest remains reproducible after later changes. It records
32 starter paths, 32 shared paths, 26 identical files, six modified files,
zero starter-only backend paths and 80 portfolio-only backend paths. The six
modified paths are `medusa-config.ts`, `package.json`, `src/api/middlewares.ts`,
`src/api/store/custom/route.ts`, `src/migration-scripts/initial-data-seed.ts`
and `src/scripts/seed-demo-products.ts`. The seed-file differences are type
annotations; the starter product fixture and workflow remain upstream work.
This compares one pinned snapshot aligned to the Medusa 2.25.5 dependency,
not a verified initial template revision. It does not cover the starter's
storefront, Medusa monorepo internals, generated files or license permission.

## Current commit recheck, 2026-12-27

Fetched the same exact DTC starter commit into a fresh temporary checkout and
reran the comparison against CommerceX commit `55d4b94`. The
[current backend manifest](docs/provenance/dtc-starter-backend-55d4b94.json)
again records 32 shared paths, 26 identical files, six modified files and 80
CommerceX-only backend paths. The six modified-file hashes, identical-file
list and CommerceX-only path list are identical to the older manifest above.
This verifies that the tracked backend comparison did not drift between those
two CommerceX commits; it does not extend the comparison to other source trees
or establish legal authorship. The script now accepts `--portfolio-commit` and
defaults to the current `HEAD`, recording the resolved commit in its output.
