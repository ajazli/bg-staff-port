// Restores a backup into an EMPTY database. It refuses to touch one that has data.
//   RESTORE_DATABASE_URL=postgresql://… npm run restore -- <file.ndjson.gz | db/2027-01-31.ndjson.gz>
// A path that exists on this computer is read from disk; otherwise it is fetched from backup storage.
import fs from 'fs'
import pg from 'pg'
import { createInterface } from 'readline'
import { Readable } from 'stream'
import { createGunzip } from 'zlib'
import { backupBucket, listTables, quote } from './backup.js'
import { createSchema } from './init.js'

async function parentsFirst(client, tables) {
  const { rows } = await client.query(
    `SELECT c.relname AS child, p.relname AS parent FROM pg_constraint k
     JOIN pg_class c ON c.oid = k.conrelid JOIN pg_class p ON p.oid = k.confrelid
     WHERE k.contype = 'f' AND k.connamespace = 'public'::regnamespace AND c.oid <> p.oid`
  )
  const order = []
  const visit = (t, seen = new Set()) => {
    if (order.includes(t) || seen.has(t)) return
    seen.add(t)
    rows.filter((r) => r.child === t).forEach((r) => visit(r.parent, seen))
    order.push(t)
  }
  tables.forEach((t) => visit(t))
  return order
}

export async function restore(client, gzipped) {
  if ((await listTables(client)).length) throw new Error('The target database is not empty. Nothing was changed.')
  await client.query('BEGIN')
  try {
    await createSchema(client)
    const tables = await listTables(client)
    const order = await parentsFirst(client, tables)
    for (const t of tables) await client.query(`DELETE FROM ${quote(t)}`)  // createSchema adds default leave types

    const { rows: cols } = await client.query(`SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = 'public'`)
    const known = new Set(cols.map((x) => `${x.t}.${x.c}`))

    // Load into a holding table first, so rows can then go in parents-first.
    await client.query('CREATE TEMP TABLE incoming (n BIGSERIAL, t TEXT, r JSONB) ON COMMIT DROP')
    let started = false, end = null
    const gunzip = createGunzip()
    const lines = createInterface({ input: Readable.from([gzipped]).pipe(gunzip), crlfDelay: Infinity })
    let failed = null
    gunzip.on('error', (err) => { failed = err; lines.close() })
    for await (const line of lines) {
      if (!started) { if (JSON.parse(line).backup !== 1) throw new Error('This is not a backup file.'); started = true; continue }
      if (line.startsWith('{"end":')) { end = JSON.parse(line).end; continue }
      await client.query(`INSERT INTO incoming (t, r) SELECT j->>'t', j->'r' FROM (SELECT $1::jsonb AS j) x`, [line])
    }
    if (failed || !end) throw new Error('The backup file is damaged or incomplete. Nothing was changed.')

    const { rows: fields } = await client.query('SELECT DISTINCT t, jsonb_object_keys(r) AS c FROM incoming')
    const missing = fields.filter((f) => !known.has(`${f.t}.${f.c}`)).map((f) => `${f.t}.${f.c}`)
    const lost = Object.keys(end).filter((t) => end[t] && !tables.includes(t))
    if (missing.length || lost.length) throw new Error(`This version of the app has no place for: ${[...missing, ...lost].join(', ')}`)

    for (const t of order) {
      const selfRef = t === 'users' ? `|| '{"reports_to":null}'` : ''
      const { rowCount } = await client.query(
        `INSERT INTO ${quote(t)} SELECT p.* FROM incoming i, jsonb_populate_record(NULL::${quote(t)}, i.r ${selfRef}) p WHERE i.t = $1 ORDER BY i.n`, [t]
      )
      if (rowCount !== (end[t] || 0)) throw new Error(`${t}: expected ${end[t]} rows, found ${rowCount}`)
    }
    await client.query(`UPDATE users u SET reports_to = i.r->>'reports_to' FROM incoming i WHERE i.t = 'users' AND i.r->>'id' = u.id AND i.r->>'reports_to' IS NOT NULL`)

    // Continue numbering after the restored rows.
    const { rows: serials } = await client.query(
      `SELECT table_name AS t, column_name AS c FROM information_schema.columns
       WHERE table_schema = 'public' AND column_default LIKE 'nextval(%'`
    )
    for (const { t, c } of serials) {
      await client.query(`SELECT setval(pg_get_serial_sequence($1, $2), COALESCE((SELECT MAX(${quote(c)}) FROM ${quote(t)}), 0) + 1, false)`, [quote(t), c])
    }
    await client.query('COMMIT')
    return end
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  }
}

const target = process.env.RESTORE_DATABASE_URL
const source = process.argv[2]
if (!target || !source) {
  console.error('Usage: RESTORE_DATABASE_URL=… npm run restore -- <backup file>')
  process.exit(1)
}
const client = new pg.Client({ connectionString: target, ssl: process.env.RESTORE_SSL === 'off' ? false : { rejectUnauthorized: false } })
try {
  let body
  if (fs.existsSync(source)) body = fs.readFileSync(source)
  else {
    const bucket = backupBucket()
    if (!bucket) throw new Error(`${source} was not found, and backup storage is not set up.`)
    body = (await bucket.get(source)).body
  }
  await client.connect()
  console.log('Restored:', await restore(client, body))
} catch (err) {
  console.error('Restore failed:', err.message)
  process.exitCode = 1
} finally {
  await client.end().catch(() => {})
}
