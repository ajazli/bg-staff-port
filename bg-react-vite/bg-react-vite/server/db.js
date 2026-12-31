import 'dotenv/config'
import pg from 'pg'

const { Pool } = pg
const POOL_SIZE = 10

export const connection = {
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
}

export const pool = new Pool({
  ...connection,
  // Opening a connection takes several round trips to the database, so keep them open.
  max: POOL_SIZE,
  idleTimeoutMillis: 0,
  keepAlive: true,
  connectionTimeoutMillis: 15_000,
  query_timeout: 30_000,
  idle_in_transaction_session_timeout: 30_000,
})

pool.on('error', (err) => {
  console.error('Unexpected PostgreSQL client error', err)
})

// Runs fn(client) in one transaction on one connection. Never send BEGIN through
// pool.query(): each call may use a different connection.
export async function transaction(fn) {
  const client = await pool.connect()
  let broken
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    await client.query('ROLLBACK').catch((e) => { broken = e })
    throw err
  } finally {
    client.release(broken)
  }
}

// Opens every connection up front, then checks them each minute so a dropped one
// is replaced before anyone has to wait for it.
export function keepWarm() {
  const touch = () => Promise.allSettled(Array.from({ length: POOL_SIZE }, () => pool.query('SELECT 1')))
    .then((all) => {
      const failed = all.find((r) => r.status === 'rejected')
      if (failed) console.error('Database check failed:', failed.reason.message)
    })
  touch()
  setInterval(touch, 60_000).unref()
}
