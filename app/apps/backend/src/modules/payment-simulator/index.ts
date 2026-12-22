import { AbstractPaymentProvider, MedusaError, PaymentSessionStatus } from '@medusajs/framework/utils'
import type {
  AuthorizePaymentInput,
  AuthorizePaymentOutput,
  CapturePaymentInput,
  CapturePaymentOutput,
  GetPaymentStatusInput,
  GetPaymentStatusOutput,
  InitiatePaymentInput,
  InitiatePaymentOutput,
  PaymentProviderInput,
  CancelPaymentInput,
  CancelPaymentOutput,
  DeletePaymentInput,
  DeletePaymentOutput,
  UpdatePaymentInput,
  UpdatePaymentOutput,
  ProviderWebhookPayload,
  WebhookActionResult,
  RefundPaymentInput,
  RefundPaymentOutput,
  RetrievePaymentInput,
  RetrievePaymentOutput,
} from '@medusajs/framework/types'
import { Pool } from 'pg'

type ProviderOptions = { databaseUrl?: string }
type PaymentRecord = { status: string; captured_at: Date | null; amount: string; refunded_amount: string; currency_code: string }
type SimulatorScenario = 'success' | 'decline' | 'timeout'

export class PaymentSimulatorProvider extends AbstractPaymentProvider<ProviderOptions> {
  static identifier = 'payment-simulator'
  private pool: Pool

  constructor(container: Record<string, unknown>, options: ProviderOptions) {
    super(container, options)
    this.pool = new Pool({ connectionString: options.databaseUrl || process.env.DATABASE_URL })
  }

  static validateOptions(options: ProviderOptions) {
    if (!options.databaseUrl && !process.env.DATABASE_URL) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, 'Payment simulator requires DATABASE_URL')
    }
  }

  static async runMigrations({ container }: { container: Record<string, any> }) {
    const pg = container.resolve('pg_connection')
    await pg.raw(`CREATE TABLE IF NOT EXISTS commerce_payment_simulator (
      session_id text PRIMARY KEY,
      amount numeric NOT NULL CHECK (amount > 0),
      currency_code text NOT NULL,
      status text NOT NULL CHECK (status IN ('pending','authorized','captured','partially_refunded','refunded','canceled','declined','timed_out')),
      refunded_amount numeric NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0),
      captured_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`)
  }

  static async revertMigration({ container }: { container: Record<string, any> }) {
    const pg = container.resolve('pg_connection')
    await pg.raw('DROP TABLE IF EXISTS commerce_payment_simulator')
  }

  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    const sessionId = String(input.data?.session_id || '')
    if (!sessionId) throw new MedusaError(MedusaError.Types.INVALID_DATA, 'Payment session id is required')
    const requestedScenario = input.data?.scenario
    if (requestedScenario !== undefined && !['success','decline','timeout'].includes(String(requestedScenario))) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, 'Unsupported simulator scenario')
    }
    const scenario = (requestedScenario ?? 'success') as SimulatorScenario
    const initialStatus = scenario === 'decline' ? 'declined' : scenario === 'timeout' ? 'timed_out' : 'pending'
    await this.pool.query(
      `INSERT INTO commerce_payment_simulator (session_id, amount, currency_code, status)
       VALUES ($1,$2,$3,$4) ON CONFLICT (session_id) DO UPDATE
       SET amount=EXCLUDED.amount,currency_code=EXCLUDED.currency_code,status=EXCLUDED.status,updated_at=now()`,
      [sessionId, String(input.amount), input.currency_code.toLowerCase(), initialStatus],
    )
    return { id: sessionId, status: scenario === 'decline' ? PaymentSessionStatus.ERROR : PaymentSessionStatus.PENDING,
      data: { session_id: sessionId, simulator_scenario: scenario } }
  }

  async authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> {
    const id = this.sessionId(input)
    const result = await this.pool.query(
      `UPDATE commerce_payment_simulator SET status='authorized',updated_at=now()
       WHERE session_id=$1 AND status IN ('pending','authorized') RETURNING status`, [id],
    )
    if (result.rowCount) return { status: PaymentSessionStatus.AUTHORIZED, data: { session_id: id } }
    const existing = await this.get(input)
    if (existing?.status === 'captured') return { status: PaymentSessionStatus.CAPTURED, data: { session_id: id } }
    throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, 'Simulator payment is missing or cannot be authorized')
  }

  async capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput> {
    const id = this.sessionId(input)
    const result = await this.pool.query(
      `UPDATE commerce_payment_simulator SET status='captured',captured_at=COALESCE(captured_at,now()),updated_at=now()
       WHERE session_id=$1 AND status IN ('authorized','captured') RETURNING status`, [id],
    )
    if (!result.rowCount) throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, 'Simulator payment is missing or cannot be captured')
    return { data: { session_id: id, captured: true } }
  }

  async getPaymentStatus(input: GetPaymentStatusInput): Promise<GetPaymentStatusOutput> {
    const row = await this.get(input)
    const status = row?.status === 'captured' || row?.status === 'partially_refunded' ? PaymentSessionStatus.CAPTURED
      : row?.status === 'authorized' ? PaymentSessionStatus.AUTHORIZED
        : row?.status === 'declined' ? PaymentSessionStatus.ERROR
          : row?.status === 'canceled' ? PaymentSessionStatus.CANCELED : PaymentSessionStatus.PENDING
    return { status, data: { session_id: this.sessionId(input), captured_at: row?.captured_at?.toISOString() ?? null } }
  }

  async shutdown(): Promise<void> {
    await this.pool.end()
  }

  async retrievePayment(input: RetrievePaymentInput): Promise<RetrievePaymentOutput> {
    const row = await this.get(input)
    return { data: row ? { session_id: this.sessionId(input), status: row.status, captured_at: row.captured_at?.toISOString() ?? null } : {} }
  }

  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    const id = this.sessionId(input)
    const refundAmount = this.amount(input.amount)
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const payment = await client.query<PaymentRecord>(
        `SELECT status,amount,refunded_amount,currency_code,captured_at
           FROM commerce_payment_simulator WHERE session_id=$1 FOR UPDATE`, [id],
      )
      const row = payment.rows[0]
      if (!row || !['captured', 'partially_refunded'].includes(row.status)) {
        throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, 'Simulator payment is missing or cannot be refunded')
      }
      const total = Number(row.amount)
      const alreadyRefunded = Number(row.refunded_amount)
      const remaining = total - alreadyRefunded
      if (!Number.isFinite(total) || !Number.isFinite(alreadyRefunded) || refundAmount > remaining + 0.000001) {
        throw new MedusaError(MedusaError.Types.INVALID_DATA, 'Refund amount exceeds the captured simulator payment amount')
      }
      const nextRefunded = alreadyRefunded + refundAmount
      const nextStatus = Math.abs(nextRefunded - total) < 0.000001 ? 'refunded' : 'partially_refunded'
      await client.query(
        `UPDATE commerce_payment_simulator
            SET status=$2,refunded_amount=$3,updated_at=now() WHERE session_id=$1`,
        [id, nextStatus, String(nextRefunded)],
      )
      await client.query('COMMIT')
      return { data: { session_id: id, refunded: true, amount: refundAmount, remaining_amount: Math.max(0, total - nextRefunded) } }
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  }

  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    const id = this.sessionId(input)
    await this.pool.query(`UPDATE commerce_payment_simulator SET status='canceled',updated_at=now()
      WHERE session_id=$1 AND status IN ('pending','authorized','timed_out','canceled')`, [id])
    return { data: { session_id: id, canceled: true } }
  }
  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> {
    const id = this.sessionId(input)
    await this.pool.query('DELETE FROM commerce_payment_simulator WHERE session_id=$1', [id])
    return { data: { session_id: id } }
  }
  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> {
    const id = this.sessionId(input)
    await this.pool.query('UPDATE commerce_payment_simulator SET amount=$2,currency_code=$3,updated_at=now() WHERE session_id=$1',
      [id, String(input.amount), input.currency_code.toLowerCase()])
    return { data: { session_id: id } }
  }
  async getWebhookActionAndData(_payload: ProviderWebhookPayload['payload']): Promise<WebhookActionResult> {
    return { action: 'not_supported' as WebhookActionResult['action'] }
  }

  private sessionId(input: PaymentProviderInput): string {
    const id = input.data?.session_id
    if (typeof id !== 'string' || !id) throw new MedusaError(MedusaError.Types.INVALID_DATA, 'Payment session id is required')
    return id
  }
  private async get(input: PaymentProviderInput): Promise<PaymentRecord | undefined> {
    const result = await this.pool.query<PaymentRecord>(
      'SELECT status,captured_at,amount,refunded_amount,currency_code FROM commerce_payment_simulator WHERE session_id=$1',
      [this.sessionId(input)],
    )
    return result.rows[0]
  }

  private amount(input: unknown): number {
    const rawValue = typeof input === 'object' && input !== null && 'value' in input
      ? input.value
      : input
    const value = typeof rawValue === 'number' ? rawValue : Number(String(rawValue))
    if (!Number.isFinite(value) || value <= 0) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, 'Refund amount must be a positive finite number')
    }
    return value
  }
}

export default { services: [PaymentSimulatorProvider] }
