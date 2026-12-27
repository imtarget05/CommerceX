# CommerceX public demo browser smoke, 26 Dec 2026

Run `npm ci --prefix scripts/browser-demo --ignore-scripts --no-audit --no-fund`
and `npm --prefix scripts/browser-demo test` with Node 24 and Chrome. Set
`PUBLIC_DEMO_URL=https://commercex-lab-tan.pages.dev` to repeat against the
deployed Pages URL. Without that variable, the test serves only `public-demo/`
on a random loopback port.

Both local and public URL runs passed. Chrome created a pending order, rejected
a mismatched ticket count, confirmed the matching payment state, completed a
synthetic refund, retained the state on reload, reset it, and checked the
mobile viewport for horizontal overflow and uncaught page errors. Hosted
[CommerceX CI run 51929654558](https://github.com/imtarget05/CommerceX/actions/runs/51929654558)
at `1fd2fb8` passed `public-demo-browser`, backend and finance jobs. The
workflow remains failed at the strict npm supply-chain audit.

The Pages app is a browser-only synthetic simulation with session storage.
This smoke test does not exercise Medusa, PostgreSQL, Kafka, a real payment
provider, server persistence or production financial authorization.

## Public D1 API follow-up, 27 Dec 2026

The browser-only description above applies to the earlier UI smoke. The
deployed site now also has a Pages Function backed by D1 for a separate
synthetic guest checkout slice. Ran
`EDGE_DEMO_URL=https://commercex-lab-tan.pages.dev node scripts/edge_demo_smoke.mjs`
against the public URL: PASS. The script checked concurrent idempotent
checkout, scope and origin denial, confirmation replay, a subsequent read
from D1, and fixture reset. Hosted
[run 52070493578](https://github.com/imtarget05/CommerceX/actions/runs/52070493578)
passed all five jobs on commit `1e6fea4`. The D1 slice is independent of
Medusa and does not validate real payment settlement or Medusa persistence.
The same public URL passed the Chrome browser smoke again on 27 Dec 2026:
pending-order mismatch, payment state, denied finance route, reload, reset,
and mobile layout.
