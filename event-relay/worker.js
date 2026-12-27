import {setTimeout as sleep} from 'node:timers/promises'
import pg from 'pg'
import { Kafka, logLevel } from 'kafkajs'
import { pathToFileURL } from 'node:url'
import { publishOne, reconcileSimulatorPayments, reconcileCancellations } from './publish.js'

import { getGapReport } from './gap-check.js'
import { recoverCheckout } from './recover-checkout.js'

const POLL_INTERVAL_MS = 2000
const STUCK_THRESHOLD_MINUTES = 5

export async function runWorker(db, producer, options = {}) {
  const {
    pollInterval = POLL_INTERVAL_MS,
    stuckThreshold = STUCK_THRESHOLD_MINUTES,
    onAlert,
    onPublish,
    maxIterations, signal, batchSize = 100,
    reconcilePayments = false, reconcileCancelledOrders = false
  } = options
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 ||
      (maxIterations !== undefined && (!Number.isSafeInteger(maxIterations) || maxIterations < 1))) {
    throw new RangeError('invalid worker limits')
  }
  let iterations = 0
  while (!signal?.aborted && (maxIterations === undefined || iterations < maxIterations)) {
    iterations++
    if (options.recoverCheckouts) await recoverCheckout(db)
    if (reconcilePayments) await reconcileSimulatorPayments(db)
    if (reconcileCancelledOrders) await reconcileCancellations(db)
    let published = 0
    while (!signal?.aborted && published < batchSize && await publishOne(db, producer)) {
      published++
      if (onPublish) await onPublish()
    }
    if (signal?.aborted) break
    const { gap, stuck, conflicts, paymentGap } = await checkHealth(db, stuckThreshold, reconcilePayments)
    if (gap.length > 0 || stuck.length > 0 || conflicts.length > 0 || paymentGap.length > 0) {
      const alert = {
        type: 'health',
        gapCount: gap.length,
        stuckCount: stuck.length,
        conflictCount: conflicts.length,
        paymentGapCount: paymentGap.length,
        checkedAt: new Date().toISOString()
      }
      if (onAlert) await onAlert(alert)
      else console.error('WORKER ALERT:', JSON.stringify(alert))
    }
    if (!published && iterations !== maxIterations) {
      try {
        await sleep(pollInterval, undefined, {signal})
      } catch (error) {
        if (error.name !== 'AbortError') throw error
      }
    }
  }
  return { iterations }
}

export function checkHealth(db, threshold = STUCK_THRESHOLD_MINUTES, includePaymentGaps = false) {
  return getGapReport(db, threshold, includePaymentGaps)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.DATABASE_URL || !process.env.KAFKA_BOOTSTRAP_SERVERS) {
    throw new Error('missing relay configuration')
  }
  const db = new pg.Client({connectionString: process.env.DATABASE_URL})
  await db.connect()
  const kafka = new Kafka({brokers: process.env.KAFKA_BOOTSTRAP_SERVERS.split(','), logLevel: logLevel.ERROR})
  const producer = kafka.producer({allowAutoTopicCreation: false})
  const shutdown = new AbortController()
  for (const name of ['SIGINT','SIGTERM']) process.once(name,()=>shutdown.abort())
  try {
    await producer.connect()
    const result = await runWorker(db, producer, {
      recoverCheckouts: process.env.RECOVER_CHECKOUTS === '1',
      reconcilePayments: process.env.RECONCILE_SIMULATOR_PAYMENTS === '1',
      reconcileCancelledOrders: process.env.RECONCILE_CANCELLATIONS === '1',
      signal: shutdown.signal,
      maxIterations: process.env.WORKER_MAX_ITERATIONS === 'continuous'
        ? undefined : Number(process.env.WORKER_MAX_ITERATIONS ?? '1'),
      onAlert: (alert) => {
        console.error('WORKER ALERT:', JSON.stringify(alert))
      }
    })
    console.log('WORKER COMPLETE:', JSON.stringify(result))
  } finally {
    try { await producer.disconnect() } finally { await db.end() }
  }
}
