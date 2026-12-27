# Checkout outbox transaction boundary

Reviewed the locally installed `@medusajs/core-flows` 2.25.5
`dist/cart/workflows/complete-cart.js` on 27 Dec 2026. The workflow invokes
`createOrdersStep`, then creates remote order/cart links and marks the cart
complete, then authorizes the payment session, records order transactions and
invokes its `orderCreated` hook. These are workflow steps, not one SQL
transaction owned by the custom checkout route.

`event-relay/install.sql` currently writes `order.completed` outbox rows via
an `AFTER INSERT OR UPDATE OF status` trigger on `commerce_idempotency`.
The route sets that row to `completed` only after the Medusa workflow returns
a finished order. The outbox row and completion marker therefore share one
PostgreSQL transaction. The prior Medusa order creation does not share it;
the [live checkout/Kafka drill](../validation/com16-live-checkout-kafka-2026-12-27.md)
observed this gap directly after an injected process exit.

An order-row or order-cart-link trigger is not a safe replacement for this
completed-event boundary. In the installed flow, the order and link can exist
before payment authorization. Publishing `order.completed` from either point
could announce a checkout that later fails or is compensated. The Medusa
`orderCreated` hook runs after authorization, but it is still a separate
workflow step, so a hook failure or process crash cannot prove one atomic SQL
commit with the earlier order insert.

The current release contract is therefore **eventual, recoverable delivery**:
reconcile abandoned checkout claims against the Medusa order/cart link,
record the completion marker and outbox together, audit gaps, and deliver to
Kafka at least once with an idempotent inbox. Do not claim atomic order
creation with its outbox until a tested upstream-supported workflow design
places the final success decision and event insert in the same transaction.
Keep the idempotent route's crash/replay and the outbox gap monitor enabled.
