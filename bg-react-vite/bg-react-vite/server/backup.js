import crypto from 'crypto'
import { once } from 'events'
import pg from 'pg'
import { createGzip } from 'zlib'
import { connection } from './db.js'
import { openBucket } from './storage.js'

const KEEP = 30           // daily copies
const HOUR_SGT = 3        // taken after 3am, when the café is closed
const FOLDER = 'db/'
const LOCK = 720_131      // any fixed number: stops two running servers backing up at once

export const backupBucket = () => openBucket('BACKUP', { timeout: 5 * 60_000 })

export const quote = (name) => `"${name.replaceAll('"', '""')}"`

export async function listTables(client) {
  const { rows } = await client.query(
    `SELECT table_name AS name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`
  )
  return rows.map((r) => r.name)
}

// Gzipped lines: a header, one line per row, then the row counts. Every table is
// included automatically, all read from one snapshot so they agree with each other.
export async function exportDatabase(client) {
  const gzip = createGzip()
  const chunks = []
  gzip.on('data', (c) => chunks.push(c))
  const ended = once(gzip, 'end')
  const write = async (line) => { if (!gzip.write(line + '\n')) await once(gzip, 'drain') }

  const counts = {}
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  try {
    await write(JSON.stringify({ backup: 1, takenAt: new Date().toISOString() }))
    for (const table of await listTables(client)) {
      counts[table] = 0
      await client.query(`DECLARE rows_cur CURSOR FOR SELECT to_jsonb(t)::text AS r FROM ${quote(table)} t`)
      for (;;) {
        const { rows } = await client.query('FETCH 50 FROM rows_cur')
        if (!rows.length) break
        // The row stays as text, so numbers and dates are never altered by JavaScript.
        for (const { r } of rows) await write(`{"t":${JSON.stringify(table)},"r":${r}}`)
        counts[table] += rows.length
      }
      await client.query('CLOSE rows_cur')
    }
    await write(JSON.stringify({ end: counts }))
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    gzip.destroy()
    ended.catch(() => {})
    throw err
  }
  gzip.end()
  await ended
  return { body: Buffer.concat(chunks), counts }
}

const sgt = (at) => new Date(at.getTime() + 8 * 3600_000)
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

// Returns the new backup's name, or null if another server is already making one.
export async function runBackup(bucket, key) {
  const client = new pg.Client(connection)
  client.on('error', (err) => console.error('Backup connection error:', err.message))
  await client.connect()
  try {
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK])
    if (!rows[0].ok) return null

    const { body, counts } = await exportDatabase(client)
    if (!counts.users) throw new Error('refusing to save a backup with no staff in it')
    await bucket.put(key, body, 'application/gzip')
    const saved = await bucket.get(key)
    if (sha(saved.body) !== sha(body)) throw new Error('the saved copy does not match')

    const total = Object.values(counts).reduce((a, b) => a + b, 0)
    console.log(`Backup saved: ${key}, ${total} rows, ${(body.length / 1e6).toFixed(1)} MB.`)
    return key
  } finally {
    await client.end().catch(() => {})
  }
}

// Only daily copies are removed, and only after a new one has been saved and checked.
export async function removeOld(bucket) {
  const daily = (await bucket.list(FOLDER)).filter((k) => /^db\/\d{4}-\d\d-\d\d\.ndjson\.gz$/.test(k))
  for (const key of daily.slice(0, Math.max(0, daily.length - KEEP))) await bucket.remove(key)
}

export async function backupIfDue(bucket, now = new Date()) {
  const local = sgt(now)
  if (local.getUTCHours() < HOUR_SGT) return null
  const key = `${FOLDER}${local.toISOString().slice(0, 10)}.ndjson.gz`
  if ((await bucket.list(key)).includes(key)) return null
  const saved = await runBackup(bucket, key)
  if (saved) await removeOld(bucket)
  return saved
}

export function scheduleBackups() {
  const bucket = backupBucket()
  if (!bucket) return console.log('Daily backups are off: no backup storage is set up.')
  let busy = false
  const check = async () => {
    if (busy) return
    busy = true
    try { await backupIfDue(bucket) } catch (err) { console.error('BACKUP FAILED, will try again:', err.message) } finally { busy = false }
  }
  // Checking often means a restart or a failed attempt only delays the day's copy.
  setTimeout(check, 60_000).unref()
  setInterval(check, 30 * 60_000).unref()
}
