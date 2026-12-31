import crypto from 'crypto'
import { pool } from './db.js'
import { bucketReady, deleteObject, getObject, putObject } from './storage.js'

// A file is either inline in its row as a data: URL, or in the bucket under the row's key.
const KINDS = {
  avatar:   { table: 'users',     inline: 'avatar_url',     key: 'avatar_key',     version: 'photo_version' },
  leave:    { table: 'leaves',    inline: 'attachment_url', key: 'attachment_key', version: '0' },
  breakage: { table: 'breakages', inline: 'attachment_url', key: 'attachment_key', version: '0' },
}

export class BadFile extends Error {}

export function parseDataUrl(value) {
  const m = /^data:([\w.+-]+\/[\w.+-]+)?(?:;[\w-]+=[^;,]*)*;base64,/.exec(String(value).slice(0, 300))
  if (!m) return null
  return { mime: (m[1] || 'application/octet-stream').toLowerCase(), body: Buffer.from(value.slice(m[0].length), 'base64') }
}

// Returns the values to save in the row's inline and key columns.
export async function storeUpload(kind, value) {
  if (!value) return { inline: null, key: null }
  const file = parseDataUrl(value)
  if (!file || !file.body.length) throw new BadFile('That file could not be read. Please choose it again.')
  if (bucketReady) {
    const key = `${kind}/${crypto.randomUUID()}`
    try {
      await putObject(key, file.body, file.mime)
      return { inline: null, key }
    } catch (err) {
      // Don't lose the upload: keep it in the row, and moveToBucket() retries at the next start.
      console.error(err)
    }
  }
  return { inline: value, key: null }
}

export async function removeFiles(keys) {
  if (!bucketReady) return
  for (const key of keys.filter(Boolean)) {
    try { await deleteObject(key) } catch (err) { console.error('Could not delete stored file:', err.message) }
  }
}

// ─── Signed links ────────────────────────────────────────────────────────────
// <img> and <a> can't send the sign-in token, so /app-data hands each user links
// only for files they may see. A link works for 12 to 24 hours and stays the same
// within each 12-hour window, so browsers can cache the file.
const WINDOW = 12 * 3600
const secret = () => crypto.createHash('sha256').update(`files:${process.env.JWT_SECRET}`).digest()
const sign = (kind, id, version, exp) =>
  crypto.createHmac('sha256', secret()).update(JSON.stringify([kind, String(id), String(version), String(exp)])).digest('base64url')

export function fileUrl(kind, id, version = 0) {
  const exp = (Math.floor(Date.now() / 1000 / WINDOW) + 2) * WINDOW
  return `/api/files/${kind}/${encodeURIComponent(id)}?v=${version}&e=${exp}&s=${sign(kind, id, version, exp)}`
}

const INLINE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'application/pdf'])

export async function serveFile(req, res) {
  try {
    const { kind, id } = req.params
    const { v = '', e = '', s = '' } = req.query
    const spec = Object.hasOwn(KINDS, kind) ? KINDS[kind] : null
    const given = Buffer.from(String(s))
    const expected = Buffer.from(sign(kind, id, v, e))
    if (!spec || given.length !== expected.length || !crypto.timingSafeEqual(given, expected) || Number(e) * 1000 < Date.now()) {
      return res.status(403).json({ error: 'This link has expired. Refresh the page and try again.' })
    }

    const { rows } = await pool.query(
      `SELECT ${spec.key} AS key, CASE WHEN ${spec.key} IS NULL THEN ${spec.inline} END AS inline
       FROM ${spec.table} WHERE id = $1 AND ${spec.version} = $2`, [id, Number(v)]
    )
    const file = rows[0]?.key ? await getObject(rows[0].key) : rows[0]?.inline ? parseDataUrl(rows[0].inline) : null
    if (!file) return res.status(404).json({ error: 'File not found' })

    // Uploads are untrusted: only show known-safe types in the browser, download the rest.
    const safe = INLINE_TYPES.has(file.mime)
    res.set({
      'Content-Type': safe ? file.mime : 'application/octet-stream',
      'Content-Disposition': safe ? 'inline' : 'attachment',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=86400, immutable',
    })
    if (file.mime !== 'application/pdf') res.set('Content-Security-Policy', "default-src 'none'; sandbox")
    res.end(file.body)
  } catch (err) {
    console.error(err)
    res.status(502).json({ error: 'The file could not be loaded. Please try again.' })
  }
}

// ─── Move existing files into the bucket ─────────────────────────────────────
// Each copy is read back and compared before the row points to it. The original
// stays in the database until it is cleared separately, so nothing can be lost.
export async function moveToBucket() {
  if (!bucketReady) return
  let moved = 0, failed = 0
  for (const [kind, spec] of Object.entries(KINDS)) {
    const { rows } = await pool.query(
      `SELECT id, ${spec.version} AS version FROM ${spec.table}
       WHERE ${spec.key} IS NULL AND ${spec.inline} <> '' ORDER BY id`
    )
    for (const { id, version } of rows) {
      const key = `${kind}/${crypto.randomUUID()}`
      try {
        const { rows: [row] } = await pool.query(`SELECT ${spec.inline} AS inline FROM ${spec.table} WHERE id = $1`, [id])
        const file = row?.inline && parseDataUrl(row.inline)
        if (!file) { failed++; continue }
        await putObject(key, file.body, file.mime)
        const copy = await getObject(key)
        if (!copy.body.equals(file.body)) throw new Error('stored copy does not match')
        const done = await pool.query(
          `UPDATE ${spec.table} SET ${spec.key} = $1 WHERE id = $2 AND ${spec.key} IS NULL AND ${spec.version} = $3`,
          [key, id, version]
        )
        if (done.rowCount) moved++
        else await removeFiles([key])  // replaced or deleted meanwhile
      } catch (err) {
        failed++
        console.error(`Could not move ${kind} file:`, err.message)
      }
    }
  }
  if (moved || failed) console.log(`File storage: ${moved} moved, ${failed} left in the database.`)
}
