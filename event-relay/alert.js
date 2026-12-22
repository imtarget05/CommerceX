import { createWriteStream } from 'node:fs'
import { pathToFileURL } from 'node:url'

const LOG_FILE = process.env.ALERT_LOG || '/tmp/commercex-alert.log'

export async function sendAlert(alert) {
  const entry = JSON.stringify({
    ...alert,
    sentAt: new Date().toISOString()
  }) + '\n'
  const stream = createWriteStream(LOG_FILE, {flags: 'a'})
  stream.write(entry)
  stream.end()
  console.error('ALERT:', entry.trim())
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const alert = {
    type: 'test',
    message: 'CommerceX COM-16 alert smoke test',
    source: 'event-relay/alert.js'
  }
  await sendAlert(alert)
  console.log('ALERT DISPATCHED:', JSON.stringify(alert))
}