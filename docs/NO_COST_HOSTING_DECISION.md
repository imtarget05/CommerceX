# No-cost hosting decision, updated 27 Dec 2026

The separate public URL, <https://commercex-lab-tan.pages.dev/>, now serves a
Pages Function backed by a private D1 database. The owner confirmed Workers
Free; this is the account's fifth D1 database, within the documented Free
limit of ten. The API supports only synthetic guest checkout and simulator
confirmation. It does not host Medusa, PostgreSQL, Redis, the finance service
or a payment provider. Public refund/admin/finance routes are absent. The
[D1 Free plan](https://developers.cloudflare.com/d1/platform/pricing/) stops
requests at its quotas; [Pages Functions Free requests](https://developers.cloudflare.com/pages/functions/pricing/)
share the Workers Free daily limit.

The current Compose stack requires PostgreSQL and Redis. Render's [Free plan
documentation](https://render.com/docs/free) says that Free web services spin
down after 15 minutes and lose local filesystem changes, Free Postgres expires
after 30 days, a workspace can have only one Free Postgres and one Free Key
Value instance, and Free web services cannot receive private network traffic.
The account already has other active Free web services, which share 750 Free
instance hours per workspace per month. Render can bill supplementary outbound
bandwidth or build minutes if a payment method is present. The payment method
and spend-limit state have not been verified here.

Do not deploy a full-stack CommerceX demo to Render until the account's billing
limits and a durable, private data plan are verified. A Free ephemeral service
would not satisfy the required persistence, recovery, or finance isolation
checks. The Pages URL demonstrates a live checkout API and database for a
synthetic sandbox. It must not be presented as a deployed Medusa/finance stack.
