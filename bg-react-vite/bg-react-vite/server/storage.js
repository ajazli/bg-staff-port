import { AwsClient } from 'aws4fetch'

// Private S3-compatible bucket. Without these settings, files stay in the database.
const { FILES_BUCKET, FILES_ENDPOINT, FILES_KEY_ID, FILES_SECRET, FILES_REGION = 'auto' } = process.env

export const bucketReady = !!(FILES_BUCKET && FILES_ENDPOINT && FILES_KEY_ID && FILES_SECRET)

const client = bucketReady && new AwsClient({
  accessKeyId: FILES_KEY_ID, secretAccessKey: FILES_SECRET, region: FILES_REGION, service: 's3', retries: 2,
})

function urlFor(key) {
  const u = new URL(FILES_ENDPOINT)
  return `${u.protocol}//${FILES_BUCKET}.${u.host}/${key}`
}

async function send(method, key, init = {}) {
  const res = await client.fetch(urlFor(key), { method, signal: AbortSignal.timeout(20_000), ...init })
  if (!res.ok) throw new Error(`File storage ${method} failed: ${res.status}`)
  return res
}

export async function putObject(key, body, mime) {
  await send('PUT', key, { body, headers: { 'Content-Type': mime } })
}

export async function getObject(key) {
  const res = await send('GET', key)
  return { mime: res.headers.get('content-type') || '', body: Buffer.from(await res.arrayBuffer()) }
}

export async function deleteObject(key) {
  await send('DELETE', key)
}
