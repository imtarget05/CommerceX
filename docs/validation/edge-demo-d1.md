# CommerceX guest checkout edge slice, 27 Dec 2026

The existing Pages preview previously kept all orders in browser
`sessionStorage`. The new `functions/api/orders.js` and
`functions/api/orders/confirm.js` use a private D1 binding for synthetic guest
checkout. The API owns route prices and order IDs. A unique
`(session_id,idempotency_key)` constraint prevents two concurrent requests
with the same key from creating two orders. Changed details under that key
return 409. Confirmation requires the session and original quantity, changes
only a pending order, and reports a later confirmation as a replay. Session
reset deletes that session's created orders. A session is a random browser
identifier for a synthetic sandbox, **not production authentication**.

The UI loads its order list from the API when available. It labels the data as
synthetic and payment as simulated. The public API contains no refund,
finance-journal, admin, Medusa or payment-provider mutation route. Existing
fixture orders are read-only. The static browser preview retains its own
refund interaction and identifies itself as a preview if the API is absent.

Local Wrangler 4.125.0 with isolated D1 passed the API smoke: two concurrent
checkouts under one key produced one 201 and one 200 for the same order;
changed payload 409; mismatched quantity 409; foreign session 404; first
confirmation and replay returned the same paid state; reset removed one
session order. `/api/admin` and `/api/finance` returned 404. Chrome passed
both the API+D1 and static preview modes, including reload persistence and
mobile layout. CI runs the API and browser against a fresh local D1 database
without Cloudflare credentials.

This is a live-capable customer-facing slice built with Pages Functions and
D1, separate from the Medusa application. It does **not** prove Medusa
checkout, its PostgreSQL transaction behavior, Kafka delivery, Spring finance,
refund approval, a PSP, or a full-stack cloud recovery. Those are verified
only to the extent described in the local Medusa/finance evidence. Do not use
the edge URL as evidence for those upstream gates.

## Public deployment

The owner confirmed Workers Free. The `commercex-edge-demo` D1 database was
created in APAC and seeded with eight read-only synthetic fixture orders.
`DEMO_DB` was bound only to the production `commercex-lab-tan` Pages project;
the existing compatibility date stayed unchanged. Wrangler deployed the
Function bundle and static assets. The stable
<https://commercex-lab-tan.pages.dev/> URL passed the API smoke for concurrent
idempotency, changed-key conflict, foreign-session denial, quantity mismatch,
confirmation replay, persistence and reset. Chrome passed order creation,
confirmation, reload, reset and mobile layout; the public UI omitted refund.
Hosted [CI run 52063263808](https://github.com/imtarget05/CommerceX/actions/runs/52063263808)
passed all five jobs, including fresh local D1 and the existing Medusa/finance
checks.

One first external API-smoke attempt received Cloudflare HTTP 403 error 1010
for a library client signature. Repeating it passed. Cloudflare's
[error 1010 documentation](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1010/)
identifies default non-browser user agents as a possible cause on Pages.
The smoke client now sends a descriptive user agent; Chrome's real browser
path also passed. This does not establish availability for every client.
