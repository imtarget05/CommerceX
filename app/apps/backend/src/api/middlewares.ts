import { authenticate, configureStoreSearch, defineMiddlewares } from '@medusajs/framework/http'
import { requestTelemetry } from '../lib/request-telemetry'

// The product index declares filterable `status` and `sales_channel_ids`, so
// the route narrows it to published products in the key's sales channels.
export default defineMiddlewares({
  routes: [
    {
      methods: ['ALL'],
      matcher: /^\//,
      middlewares: [requestTelemetry],
    },
    {
      method: ['POST'],
      matcher: '/store/assistant',
      middlewares: [authenticate('customer', ['session', 'bearer'], { allowUnauthenticated: true })],
    },
    {
      method: ['POST'],
      matcher: '/hooks/payment-events',
      bodyParser: { preserveRawBody: true, sizeLimit: '256kb' },
    },
    {
      method: ['POST'],
      matcher: '/admin/orders/:id/idempotent-cancel',
      middlewares: [authenticate('user', ['session', 'bearer'])],
    },
    {
      method: ['GET', 'POST'],
      matcher: '/admin/refund-approvals',
      middlewares: [authenticate('user', ['session', 'bearer'])],
    },
    {
      method: ['POST'],
      matcher: '/admin/refund-approvals/:id/approve',
      middlewares: [authenticate('user', ['session', 'bearer'])],
    },
    {
      method: ['POST'],
      matcher: '/admin/refund-approvals/:id/execute',
      middlewares: [authenticate('user', ['session', 'bearer'])],
    },
    {
      method: ['POST'],
      matcher: '/admin/order-adjustments',
      middlewares: [authenticate('user', ['session', 'bearer'])],
    },
    {
      method: ['POST'],
      matcher: '/admin/risk/score',
      middlewares: [authenticate('user', ['session', 'bearer'])],
    },
    {
      method: ['POST'],
      matcher: '/admin/allocation/recommend',
      middlewares: [authenticate('user', ['session', 'bearer'])],
    },
    {
      method: ['POST'],
      matcher: '/admin/reconciliation/:id/review',
      middlewares: [authenticate('user', ['session', 'bearer'])],
    },
    {
      method: ['GET'],
      matcher: '/admin/reconciliation',
      middlewares: [authenticate('user', ['session', 'bearer'])],
    },
    {
      method: ['POST'],
      matcher: '/admin/reconciliation/claim',
      middlewares: [authenticate('user', ['session', 'bearer'])],
    },
    {
      method: ['POST'],
      matcher: '/admin/reconciliation/:id/delivery',
      middlewares: [authenticate('user', ['session', 'bearer'])],
    },
    {
      method: ['POST'],
      matcher: '/admin/reconciliation/:id/process',
      middlewares: [authenticate('user', ['session', 'bearer'])],
    },
    {
      method: ['POST'],
      matcher: '/store/search',
      middlewares: [
        configureStoreSearch({
          allowed_indexes: {
            product: true,
          },
        }),
      ],
    },
    {
      method: ['GET'],
      matcher: '/store/recommendations',
      middlewares: [authenticate('customer', ['session', 'bearer'])],
    },
    {
      method: ['POST'],
      matcher: '/store/recommendations/consent',
      middlewares: [authenticate('customer', ['session', 'bearer'])],
    },
  ],
})
