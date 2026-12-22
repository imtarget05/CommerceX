import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import {
  classifyReservationOutcome,
  countOutcomeLabels,
  validateBenchmarkResourceProfile,
  validateBenchmarkSamples,
  validateBenchmarkWorkload,
} from '../app/apps/backend/src/lib/benchmark-statistics.mjs'
import { cleanupInventoryContentionFixtures } from './inventory-contention-cleanup.mjs'
import { validateInventoryContentionTarget } from './inventory-contention-target.mjs'

const backendRequire = createRequire(new URL('../app/apps/backend/package.json', import.meta.url))
const pg = backendRequire('pg')
const apiKey = process.env.PUBLISHABLE_API_KEY
const databaseUrl = process.env.DATABASE_URL
const stock = Number(process.env.COMMERCE_CONTENTION_STOCK ?? 10)
const rounds = Number(process.env.COMMERCE_CONTENTION_ROUNDS ?? 3)
const requestsPerRound = Number(process.env.COMMERCE_CONTENTION_REQUESTS ?? stock * 2)
const { medusaOrigin: baseUrl } = validateInventoryContentionTarget({ medusaUrl: process.env.MEDUSA_URL, databaseUrl, apiKey })
if (!Number.isInteger(stock) || stock < 1 || !Number.isInteger(rounds) || rounds < 2 ||
    !Number.isInteger(requestsPerRound) || requestsPerRound <= stock) {
  throw new Error('Contention requires positive stock, at least two rounds and more requests than stock')
}
const created = { items: [], levels: [], reservations: [], requestKeys: [] }
const runId = randomUUID()
const samples = []
const cpus = os.cpus()
const hostProfile = {
  platform: os.platform(),
  release: os.release(),
  architecture: os.arch(),
  runtime: process.version,
  cpuModel: cpus[0]?.model ?? '',
  logicalCpus: cpus.length,
  totalMemoryBytes: os.totalmem(),
}
const workload = {
  scenario: 'inventory-reservation-contention',
  fixtureVersion: 'inventory-contention-v1',
  concurrency: requestsPerRound,
  warmupRequests: 0,
  measuredRequests: requestsPerRound,
  rounds,
  stockPerRound: stock,
  hostProfile,
}
validateBenchmarkWorkload(workload)
const pool = new pg.Pool({ connectionString: databaseUrl })
const client = await pool.connect()
let report
let runError

try {
  const location = await client.query('SELECT id FROM stock_location WHERE deleted_at IS NULL LIMIT 1')
  if (!location.rows[0]) throw new Error('No stock location is seeded')
  const locId = location.rows[0].id
  const resourceStart = {
    host_free_memory_bytes: os.freemem(),
    host_load_average: os.loadavg(),
    process_rss_bytes: process.memoryUsage().rss,
    process_cpu: process.cpuUsage(),
  }
  const resourceStartedAt = performance.now()
  let peakProcessRssBytes = resourceStart.process_rss_bytes

  for (let round = 0; round < rounds; round += 1) {
    const item = await client.query(
      `INSERT INTO inventory_item (id, sku, title, requires_shipping, created_at, updated_at)
       VALUES ('iitem_contention_' || substr(md5(random()::text), 1, 16), 'contention-' || substr(md5(random()::text), 1, 8), 'Contention fixture', true, now(), now()) RETURNING id`,
    )
    const itemId = item.rows[0].id
    created.items.push(itemId)
    const levelId = `ilev_contention_${itemId.slice(-12)}`
    await client.query(
      `INSERT INTO inventory_level (id, inventory_item_id, location_id, stocked_quantity, reserved_quantity, incoming_quantity,
         raw_stocked_quantity, raw_reserved_quantity, raw_incoming_quantity, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 0, 0, $5::jsonb, '{"value":"0","precision":20}',
         '{"value":"0","precision":20}', now(), now())`,
      [levelId, itemId, locId, stock, JSON.stringify({ value: String(stock), precision: 20 })],
    )
    created.levels.push(levelId)
    const post = async (index) => {
      const key = `contend-${round}-${index}-${itemId}`
      if (!created.requestKeys.includes(key)) created.requestKeys.push(key)
      const started = performance.now()
      const response = await fetch(`${baseUrl}/store/reservations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-publishable-api-key': apiKey, 'Idempotency-Key': key },
        body: JSON.stringify({ reservations: [{ inventory_item_id: itemId, location_id: locId, quantity: 1 }] }),
      })
      return { key, status: response.status, body: await response.json(), latencyMs: performance.now() - started }
    }
    const measuredStartedAt = performance.now()
    const outcomes = await Promise.all(Array.from({ length: requestsPerRound }, (_, index) => post(index)))
    const measuredDurationMs = Number((performance.now() - measuredStartedAt).toFixed(3))
    const throughputRps = Number((requestsPerRound / (measuredDurationMs / 1000)).toFixed(3))
    peakProcessRssBytes = Math.max(peakProcessRssBytes, process.memoryUsage().rss)
    const successes = outcomes.filter((result) => result.status === 201)
    const classifiedOutcomes = outcomes.map((result) => classifyReservationOutcome(result.status, result.body))
    const statusCounts = countOutcomeLabels(classifiedOutcomes)
    if (successes.length !== stock || classifiedOutcomes.some((outcome) =>
      !['http_201', 'inventory_insufficient'].includes(outcome))) {
      throw new Error(`Round ${round} unexpected capacity result: ${JSON.stringify(statusCounts)}`)
    }
    created.reservations.push(...successes.flatMap((result) => result.body.reservations.map((reservation) => reservation.id)))
    const replay = await post(Number(successes[0].key.split('-')[2]))
    if (replay.status !== 200 || replay.body.reservations[0]?.id !== successes[0].body.reservations[0]?.id) {
      throw new Error(`Round ${round} idempotent replay failed: ${JSON.stringify(replay)}`)
    }
    const conflict = await fetch(`${baseUrl}/store/reservations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-publishable-api-key': apiKey, 'Idempotency-Key': successes[0].key },
      body: JSON.stringify({ reservations: [{ inventory_item_id: itemId, location_id: locId, quantity: 2 }] }),
    })
    if (conflict.status !== 409) throw new Error(`Round ${round} changed payload should return 409, got ${conflict.status}`)
    const state = await client.query('SELECT stocked_quantity, reserved_quantity FROM inventory_level WHERE id=$1', [levelId])
    if (Number(state.rows[0]?.stocked_quantity) !== stock || Number(state.rows[0]?.reserved_quantity) !== stock) {
      throw new Error(`Round ${round} oversold or under-reserved stock: ${JSON.stringify(state.rows[0])}`)
    }
    const rawSamples = outcomes.map((result, index) => ({
      requestId: `${runId}:round-${round + 1}:request-${index + 1}`,
      latencyMs: Number(result.latencyMs.toFixed(3)),
      outcome: classifyReservationOutcome(result.status, result.body),
    }))
    const latency = validateBenchmarkSamples(rawSamples, requestsPerRound)
    samples.push({ round: round + 1, duration_ms: measuredDurationMs, throughput_rps: throughputRps,
      outcomes: statusCounts, reserved: Number(state.rows[0].reserved_quantity),
      replay_status: replay.status, changed_payload_status: conflict.status,
      latency_ms: { p50: Number(latency.p50_ms.toFixed(3)), p95: Number(latency.p95_ms.toFixed(3)),
        p99: Number(latency.p99_ms.toFixed(3)) }, raw_samples: rawSamples })
  }
  const processCpu = process.cpuUsage(resourceStart.process_cpu)
  const processRssEndBytes = process.memoryUsage().rss
  peakProcessRssBytes = Math.max(peakProcessRssBytes, processRssEndBytes)
  const resourceProfile = {
    harness_rounds_interval_ms: Number((performance.now() - resourceStartedAt).toFixed(3)),
    host_free_memory_start_bytes: resourceStart.host_free_memory_bytes,
    host_free_memory_end_bytes: os.freemem(),
    host_load_average_start: resourceStart.host_load_average,
    host_load_average_end: os.loadavg(),
    process_rss_start_bytes: resourceStart.process_rss_bytes,
    process_rss_peak_observed_bytes: peakProcessRssBytes,
    process_rss_end_bytes: processRssEndBytes,
    process_cpu_user_ms: Number((processCpu.user / 1000).toFixed(3)),
    process_cpu_system_ms: Number((processCpu.system / 1000).toFixed(3)),
    scope: 'harness process across fixture setup, measured requests, replay and checks; excludes Medusa, PostgreSQL and Redis process use',
  }
  validateBenchmarkResourceProfile(resourceProfile)
  report = { run_id: runId, result: 'PASS', workload, resource_profile: resourceProfile,
    stock_per_round: stock, requests_per_round: requestsPerRound,
    rounds: samples, no_oversell: samples.every((sample) => sample.reserved === stock),
    latency_unit: 'ms', scope: 'local synthetic inventory only' }
} catch (error) {
  runError = error
}

try {
  await cleanupInventoryContentionFixtures(client, created)
} catch (error) {
  runError = runError
    ? new AggregateError([runError, error], 'Inventory contention benchmark and fixture cleanup failed')
    : error
}
try {
  client.release()
} catch (error) {
  runError = runError
    ? new AggregateError([runError, error], 'Inventory contention benchmark client release failed')
    : error
}
try {
  await pool.end()
} catch (error) {
  runError = runError
    ? new AggregateError([runError, error], 'Inventory contention benchmark pool shutdown failed')
    : error
}

if (runError) throw runError
if (!report) throw new Error('inventory_contention_report_missing')
console.log(JSON.stringify(report, null, 2))
