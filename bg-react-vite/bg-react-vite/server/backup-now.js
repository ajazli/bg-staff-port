// Takes a backup straight away: npm run backup
import { backupBucket, runBackup } from './backup.js'

const bucket = backupBucket()
if (!bucket) { console.error('Backup storage is not set up.'); process.exit(1) }
const stamp = new Date().toISOString().slice(0, 19).replaceAll(':', '-')
const saved = await runBackup(bucket, `db/manual-${stamp}.ndjson.gz`)
if (!saved) { console.error('Another backup is running.'); process.exit(1) }
process.exit(0)
