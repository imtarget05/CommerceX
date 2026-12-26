# CommerceX third-party notices (locally evidenced subset)

## Current Medusa 2.25.5 inventory, 26 Dec 2026

The app lock now pins Medusa packages to 2.25.5. The refreshed CycloneDX SBOM contains 1,324 package/version identities and no blank license fields after ten exact-artifact evidence checks. The inventory contains 1,587 lock paths; 82 optional-platform entries have no installed manifest on this host. Four admin packages at 2.25.5 have no archive-local license declaration. Their MIT attribution uses the versioned upstream source root LICENSE, with Enterprise exclusions; this is not a legal determination for every generated archive file. The sections below describe the prior 2.25.0 investigation and remain historical evidence. G10 is still partial.

This file records license evidence found in the current checked-in CycloneDX SBOM and installed package metadata/license files. It is not a complete legal notice bundle. Package terms can vary by version; verify the exact shipped package artifacts before redistribution.

## Application and upstream foundation

- **Medusa core / DTC starter** — MIT is documented for the upstream core in `UPSTREAM_BASELINE.md` and the starter license is present at `app/LICENSE`. The upstream root license excludes Enterprise Edition materials under separate terms. The lockfile includes `@medusajs/audit`, `@medusajs/auth-oidc`, and `@medusajs/rbac` with Enterprise Edition license text. Static review of the current config and Medusa loader found no explicit module/provider configuration for them and no default auto-load for these packages, but runtime behavior and shipped artifact contents were not observed. Applicable commercial authorization remains unresolved below. This attribution does not imply every separately published Medusa package has the same license.

## Package licenses confirmed from local package metadata or license text

| Package | Locked version | Evidence in local installed package | License |
|---|---:|---|---|
| `parent-require` | 1.0.0 | `app/node_modules/parent-require/package.json` (`licenses`) and `LICENSE` | MIT |
| `connect-dynamodb` | 3.0.5 | `app/node_modules/connect-dynamodb/LICENSE.txt` | MIT |
| `limiter` | 1.1.5 | `app/node_modules/limiter/package.json` (`licenses`) and `LICENSE.txt` | MIT |
| `busboy` | 1.6.0 | `app/node_modules/busboy/package.json` (`licenses`) and `LICENSE` | MIT |
| `streamsearch` | 1.1.0 | `app/node_modules/streamsearch/package.json` (`licenses`) and `LICENSE` | MIT |
| `exit` | 0.1.2 | `app/node_modules/exit/package.json` (`licenses`) and `LICENSE-MIT` | MIT |

Verified MIT license texts were copied without edits into `THIRD_PARTY_LICENSES/` for `parent-require@1.0.0`, `connect-dynamodb@3.0.5`, `limiter@1.1.5`, `busboy@1.6.0`, `streamsearch@1.1.0`, and `exit@0.1.2`. The directory also includes the pinned Medusa source repository's root MIT license for the four admin packages attributed above. The DTC starter's existing `app/LICENSE` is unchanged. This is a verified subset, not a complete license bundle for all dependencies.

A 2026-12-22 byte-for-byte recheck compared each of the six copied texts with its same-version installed package license file; all six matched. SHA-256 values and source paths are recorded in `G10_COMMERCE_ATTRIBUTION_REVIEW.md`. This verifies copy integrity only, not the complete notice set or legal sufficiency.

`THIRD_PARTY_PACKAGE_LICENSE_INVENTORY.csv` is generated locally by `node scripts/inventory-third-party-licenses.mjs`; pass an output path to recreate it without overwriting the checked-in inventory. It lists every `node_modules/` lock entry, installed manifest license metadata, matching license-file names with SHA-256 digests, and SBOM license labels by package/version. It does not infer licenses or read secret/config values; hashes identify local license/notice files and do not validate their legal sufficiency. In this review it contained 1,587 lock entries; 1,505 installed manifests, 1,500 declared manifest licenses, 1,376 installed packages with a license/notice file, and five present manifests without a license field. Four are the admin packages described above; `connect-dynamodb` has a local `LICENSE.txt` despite missing manifest metadata. Missing manifest files are reported separately and are not treated as missing license fields for installed packages.

The SBOM join is by package name/version; one SBOM component may match multiple nested lock paths. This inventory does not prove one-to-one component coverage or validate the dependency graph.

### Local license-evidence gaps in the package inventory

The current CSV contains 1,587 lock-path rows representing 1,324 unique package/version identities, matching the current SBOM identity count. A read-only review of unique identities found 86 without an installed package manifest/license field or local license text: 82 are optional platform-specific packages whose package files are absent from this host's installed tree, and four are the Medusa admin packages discussed above. A later offline query of exact-version npm metadata already present in the local cache returned a license value for all 82 platform packages, and all 82 values match their SBOM labels (61 MIT, 10 Apache-2.0 AND MIT, 10 MPL-2.0, one Apache-2.0). Per-package details and platform constraints are in `THIRD_PARTY_OPTIONAL_PLATFORM_LICENSES.csv`; run `node scripts/verify-optional-platform-license-evidence.mjs .` to check the evidence against the current lockfile, SBOM and local inventory. This corroborates the declared metadata labels but does not verify tarball contents, embedded license/notice texts, applicable distribution obligations, or whether every target-platform package ships. Do not treat the SBOM label alone as legal validation or assume target-platform packages are excluded from a future release. The four admin package labels are supported by the historical Medusa source-repository scope evidence described above, subject to archive provenance and legal review.

## SBOM license fields and remaining review

The current checked-in `app/SBOM.cdx.json` is CycloneDX 1.7, generated locally with cached cdxgen 12.9.3 on 2026-12-22 at `2026-12-22T07:32:39Z`. It contains 1,324 components, 1,325 dependency records, and zero blank `licenses` fields; SHA-256 is `04c7fc8f750af14d713696280baf0cc6e165a7fc912ce5727f89a4f0c0a58805`. Ten evidence-backed license values were carried forward by exact component reference after cdxgen left them blank: six from local package metadata/license text and four Medusa admin packages from the source-repository license-scope evidence below. The refresh retained the prior component identity/version set and dependency edges; it does not independently validate those license values or settle distribution notices. The three `SEE LICENSE IN LICENSE` entries resolve to local Medusa Enterprise Edition license text, not an SPDX expression. The following Medusa packages had no `license`/`licenses` metadata and no LICENSE/NOTICE file in the installed package directory during this review:

- `@medusajs/admin-sdk@2.25.0`
- `@medusajs/admin-shared@2.25.0`
- `@medusajs/admin-bundler@2.25.0`
- `@medusajs/admin-vite-plugin@2.25.0`

### Source-repository license attribution for the four admin packages

The pinned local Medusa source checkout is commit `2f8579b67864da49ca9d0e5fbaf3510b5ce01315`. Each installed admin package reports version `2.25.0` and the same repository directory as its source manifest under `../.upstream/medusa/packages/admin/`. The source root `LICENSE` says the repository is MIT except for Enterprise materials identified in `ENTERPRISE-LICENSE.md`; that file lists only the `rbac`, `auth-oidc`, and `audit` module paths and says everything outside those paths remains under the root MIT license. The four admin package directories are outside the listed Enterprise paths. On that exact-version source evidence, the four packages are attributed to the Medusa repository MIT license.

The exact-version npm tarballs were read from the local npm cache with `npm pack --offline` into `/tmp/commercex-license-review/`. Their SRI values match the four `app/package-lock.json` entries, and the package file lists contain no `LICENSE` file; package metadata also omits a `license` field. The source repository provenance still does not prove every generated archive file byte-for-byte corresponds to the source checkout or supply a notice file inside each npm package. Their four SBOM fields now record the repository-level MIT attribution supported by the pinned source tree. Local lock relationships show `@medusajs/admin-sdk` and `@medusajs/admin-shared` declared by the backend workspace; `@medusajs/admin-bundler` is a Medusa dependency and `@medusajs/admin-vite-plugin` is pulled by that bundler. This is dependency-graph evidence, not proof that every package is present in the final runtime bundle. Verify notice obligations before external distribution; no legal review is claimed.

## Scope and verification

The current checked-in SBOM details and hash are recorded above. Historical evidence below records offline inspection of four exact-version tarballs already present in npm's local cache, packed into `/tmp/commercex-license-review/`; that earlier review manually populated ten blank license fields from local evidence. A later local refresh regenerated the checked-in SBOM using cached cdxgen and preserved those ten values by exact component reference; the historical statement that the checked-in file was not replaced applies only to the earlier comparison run. The refresh did not fetch packages or establish legal completeness. No legal review was performed. Local package files and cached archives are evidence for this review, not a substitute for checking full distribution notice obligations.

## Additional locally checked Medusa package license texts

The SBOM has three packages marked `SEE LICENSE IN LICENSE`. Their installed package metadata points to the local license files below, whose first line is “Medusa Enterprise Edition License” and whose following line reserves all rights to MedusaJS, Inc. No permissive open-source license is inferred:

| Package | Locked version | Local evidence | Review status |
|---|---:|---|---|
| `@medusajs/audit` | 2.25.0 | `app/node_modules/@medusajs/audit/package.json` and `LICENSE` | Enterprise Edition terms; legal review required |
| `@medusajs/auth-oidc` | 2.25.0 | `app/node_modules/@medusajs/auth-oidc/package.json` and `LICENSE` | Enterprise Edition terms; legal review required |
| `@medusajs/rbac` | 2.25.0 | `app/node_modules/@medusajs/rbac/package.json` and `LICENSE` | Enterprise Edition terms; legal review required |

The local lock and `npm explain` show all three are direct dependencies of `@medusajs/medusa@2.25.0`; source-only search found no direct imports from CommerceX code. The current config and installed framework source show they are not explicit config entries or default-added modules, but this is not runtime or deployment-bundle proof. Resolve exact shipped artifact scope and obtain the applicable terms before external distribution; do not remove them without a separately tested compatibility change.

`THIRD_PARTY_NO_LOCAL_LICENSE_FILE.csv` is a point-in-time local inventory of dependency package directories without a recognized license/notice text file. It is not a license determination; metadata labels remain separately recorded and require source and legal review.

Regenerate it alongside the primary inventory using `node scripts/inventory-third-party-licenses.mjs /tmp/commercex-license-inventory.csv /tmp/commercex-no-local-license-files.csv`.
