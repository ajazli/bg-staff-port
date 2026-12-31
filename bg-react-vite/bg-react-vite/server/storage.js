import { AwsClient } from 'aws4fetch'

// Private S3-compatible bucket, configured by <PREFIX>_BUCKET, _ENDPOINT, _KEY_ID, _SECRET
// and optionally _REGION. Returns null when it isn't set up.
export function openBucket(prefix, { timeout = 20_000 } = {}) {
  const env = (name) => process.env[`${prefix}_${name}`]
  if (!(env('BUCKET') && env('ENDPOINT') && env('KEY_ID') && env('SECRET'))) return null

  const client = new AwsClient({
    accessKeyId: env('KEY_ID'), secretAccessKey: env('SECRET'), region: env('REGION') || 'auto', service: 's3', retries: 2,
  })
  const { protocol, host } = new URL(env('ENDPOINT'))
  const base = `${protocol}//${env('BUCKET')}.${host}/`

  const send = async (method, path, init = {}) => {
    const res = await client.fetch(base + path, { method, signal: AbortSignal.timeout(timeout), ...init })
    if (!res.ok) throw new Error(`File storage ${method} failed: ${res.status}`)
    return res
  }

  return {
    async put(key, body, mime) { await send('PUT', key, { body, headers: { 'Content-Type': mime } }) },
    async get(key) {
      const res = await send('GET', key)
      return { mime: res.headers.get('content-type') || '', body: Buffer.from(await res.arrayBuffer()) }
    },
    async remove(key) { await send('DELETE', key) },
    // Up to 1,000 keys, in alphabetical order.
    async list(folder) {
      const xml = await (await send('GET', `?list-type=2&prefix=${encodeURIComponent(folder)}`)).text()
      return [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]).sort()
    },
  }
}
