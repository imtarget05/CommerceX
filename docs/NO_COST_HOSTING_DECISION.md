# No-cost hosting decision, 26 Dec 2026

The separate public URL, <https://commercex-lab-tan.pages.dev/>, returned HTTP
200 on 26 Dec 2026. Its checked-in `public-demo/` code runs a synthetic browser
scenario. It does not host the Medusa application, PostgreSQL, Redis, or the
finance service; keep that distinction visible to recruiters.
Cloudflare's [Pages pricing](https://developers.cloudflare.com/pages/functions/pricing/)
states that static asset requests do not invoke Functions and are free and
unlimited; this demo currently has no Pages Functions.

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
checks. The Pages URL can remain a clearly labeled synthetic interaction while
the full-stack application is demonstrated from its local test evidence.
