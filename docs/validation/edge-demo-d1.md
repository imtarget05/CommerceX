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
