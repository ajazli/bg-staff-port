// Runs the real server against an empty test database:
//   TEST_DATABASE_URL=postgresql://… npm test
// It refuses to run against a database that already has tables.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { SG_PUBLIC_HOLIDAYS } from '../server/holidays.js'
import { addDays, sgNow } from '../server/time.js'

const DB = process.env.TEST_DATABASE_URL
if (!DB) throw new Error('Set TEST_DATABASE_URL to an empty test database.')
const PORT = process.env.TEST_PORT || 4999
const URL_ = `http://localhost:${PORT}/api`
const HERE = { lat: 1.30215, lng: 103.90879 }   // branch b1
const today = sgNow().date
const db = new pg.Client({ connectionString: DB })
let server, openServer
const t = {}

async function call(method, path, body, token, headers = {}) {
  const res = await fetch(URL_ + path, {
    method, body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
  })
  return { status: res.status, body: await res.json() }
}
const login = async (username, password) => (await call('POST', '/auth/login', { username, password })).body.token
const q = async (sql, args) => (await db.query(sql, args)).rows
const shift = async (uid, date, branch = 'b1', start = '00:00', end = '23:59') =>
  (await q(`INSERT INTO schedules (user_id,date,branch_id,start_time,end_time) VALUES ($1,$2,$3,$4,$5)
            ON CONFLICT (user_id,date) DO UPDATE SET branch_id=$3,start_time=$4,end_time=$5 RETURNING id`, [uid, date, branch, start, end]))[0].id
const phDays = async (uid) => (await q(`SELECT total FROM leave_balances WHERE user_id=$1 AND leave_type='PH Off-in-Lieu'`, [uid]))[0].total
const rosterOf = async (uid) => (await q(`SELECT date::text AS d, source, branch_id FROM schedules WHERE user_id=$1 AND date > $2 ORDER BY date`, [uid, today]))

before(async () => {
  await db.connect()
  const { rowCount } = await db.query(`SELECT 1 FROM information_schema.tables WHERE table_schema='public'`)
  if (rowCount) throw new Error('The test database is not empty.')
  server = spawn('node', [new URL('../server/index.js', import.meta.url).pathname], {
    env: { ...process.env, DATABASE_URL: DB, PORT, JWT_SECRET: 'test', NODE_ENV: 'test', BACKUP_BUCKET: '', FILES_BUCKET: '', FIRST_CLOCK_IN_FROM: '' }, stdio: ['ignore', 'ignore', 'inherit'],
  })
  for (let i = 0; i < 80; i++) {
    if (await fetch(`${URL_}/health`).then((r) => r.ok, () => false)) break
    await new Promise((r) => setTimeout(r, 100))
  }
  t.admin = await login('admin', 'admin123')
  t.alice = await login('alice', 'pass123')
  t.carol = await login('carol', 'carol123')
})
after(async () => { server?.kill(); openServer?.kill(); await db.end() })

test('one-time PIN: needed, checked, works once', async () => {
  const none = await call('POST', '/auth/setup-password', { userId: 'bob', password: 'bobpass1' })
  assert.equal(none.status, 403)
  assert.match(none.body.error, /manager/)
  const { body: { pin } } = await call('POST', '/users/bob/setup-pin', {}, t.admin)
  assert.match(pin, /^\d{6}$/)
  const wrong = String((Number(pin) + 1) % 1e6).padStart(6, '0')
  assert.equal((await call('POST', '/auth/setup-password', { userId: 'bob', password: 'bobpass1', pin: wrong })).status, 403)
  const right = await call('POST', '/auth/setup-password', { userId: 'bob', password: 'bobpass1', pin })
  assert.equal(right.status, 200)
  t.bob = right.body.token
  assert.equal((await call('POST', '/auth/setup-password', { userId: 'bob', password: 'again123', pin })).status, 403)
  assert.equal((await call('POST', '/users/bob/setup-pin', {}, t.alice)).status, 403)
})

test('a new PIN stops the old password and signs the person out', async () => {
  const made = await call('POST', '/users', { name: 'Dee Tan', username: 'dee', branchIds: ['b1'] }, t.admin)
  assert.equal(made.status, 201)
  const first = await call('POST', '/auth/setup-password', { userId: 'dee', password: 'deepass1', pin: made.body.pin })
  await call('POST', '/users/dee/setup-pin', {}, t.admin)
  assert.equal((await call('GET', '/auth/me', null, first.body.token)).status, 401)
  assert.equal((await call('POST', '/auth/login', { username: 'dee', password: 'deepass1' })).body.setupRequired, true)
  const { body } = await call('GET', '/app-data', null, t.admin)
  assert.ok(!JSON.stringify(body).includes('$2'), 'no password or PIN hashes are sent')
})

test('password guessing is limited, others are not blocked', async () => {
  const from = (ip) => ({ 'X-Real-IP': ip })
  const tries = await Promise.all(Array.from({ length: 14 }, () => call('POST', '/auth/login', { username: 'dave', password: 'x' }, null, from('1.1.1.1'))))
  assert.equal(tries.filter((r) => r.status === 401).length, 10)
  assert.equal(tries.filter((r) => r.status === 429).length, 4)
  assert.equal((await call('POST', '/auth/login', { username: 'dave', password: 'x' }, null, from('2.2.2.2'))).status, 401)
  for (let i = 0; i < 15; i++) assert.equal((await call('POST', '/auth/login', { username: 'alice', password: 'pass123' }, null, from('1.1.1.1'))).status, 200)
})

test('clock-in rules', async () => {
  const at = (place, token = t.carol) => call('POST', '/attendance/clock-in', { branchId: 'b1', ...place }, token)
  await db.query('DELETE FROM schedules WHERE user_id=$1 AND date=$2', ['carol', today])
  assert.match((await at(HERE)).body.error, /not scheduled/)
  await shift('carol', today, 'b1', '00:00', '00:00')
  assert.match((await at(HERE)).body.error, /shift ended/)
  await shift('carol', today)
  assert.equal((await at({ locOk: true })).status, 403, 'the phone can no longer vouch for itself')
  assert.match((await at({ lat: 1.35, lng: 103.9 })).body.error, /Too far/)
  assert.equal((await at({ lat: '1.30215', lng: null })).status, 403)
  await db.query(`INSERT INTO leaves (user_id,type,start_date,end_date,days,status) VALUES ('carol','Annual Leave',$1,$1,1,'approved')`, [today])
  assert.match((await at(HERE)).body.error, /approved leave/)
  await db.query(`DELETE FROM leaves WHERE user_id='carol'`)

  const all = await Promise.all([at(HERE), at(HERE), at(HERE)])
  assert.deepEqual(all.map((r) => r.status), [200, 200, 200])
  await db.query(`UPDATE attendance SET in_time='00:05' WHERE user_id='carol' AND date=$1`, [today])
  assert.equal((await at(HERE)).status, 200)
  const [rec] = await q('SELECT * FROM attendance WHERE user_id=$1 AND date=$2', ['carol', today])
  assert.equal(rec.in_time, '00:05', 'the first clock-in is kept')
  assert.equal(rec.expected_start, '00:00', 'lateness uses the rostered shift, not the profile')
  assert.equal(rec.loc_ok, true)
})

test('first clock-in without a shift adds one, other checks still apply', async () => {
  const port = Number(PORT) + 1
  openServer = spawn('node', [new URL('../server/index.js', import.meta.url).pathname], {
    env: { ...process.env, DATABASE_URL: DB, PORT: port, JWT_SECRET: 'test', NODE_ENV: 'test', BACKUP_BUCKET: '', FILES_BUCKET: '', FIRST_CLOCK_IN_FROM: addDays(today, -3) }, stdio: 'ignore',
  })
  for (let i = 0; i < 80 && !(await fetch(`http://localhost:${port}/api/health`).then((r) => r.ok, () => false)); i++) await new Promise((r) => setTimeout(r, 100))
  const at = async (body) => {
    const res = await fetch(`http://localhost:${port}/api/attendance/clock-in`, { method: 'POST', body: JSON.stringify({ branchId: 'b1', ...body }), headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t.bob}` } })
    return { status: res.status, body: await res.json() }
  }
  const shifts = () => q('SELECT * FROM schedules WHERE user_id=$1 AND date=$2', ['bob', today])
  await db.query(`DELETE FROM schedules WHERE user_id='bob' AND date=$1`, [today])
  await db.query(`UPDATE users SET expected_start='00:00' WHERE id='bob'`)

  assert.equal((await call('POST', '/attendance/clock-in', { branchId: 'b1', ...HERE }, t.bob)).status, 403, 'normally a shift is needed')
  assert.equal((await at({ lat: 1.35, lng: 103.9 })).status, 403)
  await db.query(`INSERT INTO leaves (user_id,type,start_date,end_date,days,status) VALUES ('bob','Annual Leave',$1,$1,1,'approved')`, [today])
  assert.match((await at(HERE)).body.error, /approved leave/)
  await db.query(`DELETE FROM leaves WHERE user_id='bob'`)
  assert.equal((await shifts()).length, 0, 'a refused clock-in adds nothing')

  assert.deepEqual((await Promise.all([at(HERE), at(HERE)])).map((r) => r.status), [200, 200])
  const [added, ...more] = await shifts()
  assert.deepEqual([added.source, added.branch_id, added.start_time, more.length], ['clockin', 'b1', null, 0])
  const record = async () => (await q('SELECT * FROM attendance WHERE user_id=$1 AND date=$2', ['bob', today]))[0]
  assert.equal((await record()).is_late, false, 'never late without a set start')
  await call('PUT', `/attendance/bob/${today}`, { inTime: '00:00', reason: 'x' }, t.admin)
  assert.equal((await record()).is_late, false)

  await call('DELETE', `/attendance/bob/${today}`, { reason: 'x' }, t.admin)
  assert.equal((await shifts()).length, 0, 'removing the clock-in removes its shift')
  const openDays = async () => (await (await fetch(`http://localhost:${port}/api/app-data`, { headers: { Authorization: `Bearer ${t.bob}` } })).json()).openDays
  assert.deepEqual(await openDays(), [today])
  await db.query(`INSERT INTO attendance (user_id,date,in_time) VALUES ('bob',$1,'08:00')`, [addDays(today, -4)])
  assert.deepEqual(await openDays(), [today], 'clock-ins from before the start day do not count')
  await db.query(`INSERT INTO attendance (user_id,date,in_time) VALUES ('bob',$1,'08:00')`, [addDays(today, -1)])
  assert.deepEqual(await openDays(), [])
  assert.match((await at(HERE)).body.error, /not scheduled/, 'only the first clock-in is excused')
  await db.query(`DELETE FROM attendance WHERE user_id='bob'`)
  await shift('bob', today, 'b1', '00:00', '00:00')
  assert.match((await at(HERE)).body.error, /shift ended/, 'people with a shift follow it as usual')
  await db.query(`DELETE FROM schedules WHERE user_id='bob' AND date=$1`, [today])
})

test('leave balances can be part days', async () => {
  const bal = async () => (await q(`SELECT total, used FROM leave_balances WHERE user_id='bob' AND leave_type='PH Off-in-Lieu'`))[0]
  const before = await bal()
  const set = (value) => call('PUT', '/users/bob/balance', { leaveType: 'PH Off-in-Lieu', field: 'total', value }, t.admin)
  assert.equal((await set(9.5)).status, 200)
  assert.equal((await bal()).total, 9.5)
  assert.equal((await set('abc')).status, 400)
  const start = addDays(today, 40)
  assert.equal((await call('POST', '/leaves', { type: 'PH Off-in-Lieu', start, end: addDays(start, 9) }, t.bob)).status, 400, '10 days is more than 9.5')
  await set(before.total)
  assert.equal((await bal()).total, before.total)
})

test('days from last year count on top of this year', async () => {
  const set = (field, value, token = t.admin) => call('PUT', '/users/bob/balance', { leaveType: 'Annual Leave', field, value }, token)
  const bal = async () => (await q(`SELECT total, used, carried FROM leave_balances WHERE user_id='bob' AND leave_type='Annual Leave'`))[0]
  const before = await bal()
  assert.equal(before.carried, 0)
  await set('total', before.used + 2)
  const start = addDays(today, 60)
  const ask = () => call('POST', '/leaves', { type: 'Annual Leave', start, end: addDays(start, 2) }, t.bob)
  assert.equal((await ask()).status, 400, '3 days is more than 2')
  assert.equal((await set('carried', 1.5, t.bob)).status, 403)
  assert.equal((await set('carried', 1.5)).status, 200)
  assert.deepEqual(await bal(), { total: before.used + 2, used: before.used, carried: 1.5 })
  assert.ok((await ask()).status < 300, '3 days fits in 3.5')
  await db.query(`DELETE FROM leaves WHERE user_id='bob' AND start_date=$1`, [start])
  await set('carried', 0); await set('total', before.total)
  assert.equal((await set('name', 1)).status, 400)
})

test('taken counts only the year the leave falls in', async () => {
  const type = 'Hospitalization Leave'
  const year = Number(today.slice(0, 4))
  await db.query(`DELETE FROM leave_balances WHERE user_id='bob' AND leave_type=$1`, [type])
  await db.query(`INSERT INTO leave_balances (user_id, leave_type, total, used) VALUES ('bob',$1,5,9)`, [type])
  const add = (start, end, days) => db.query(`INSERT INTO leaves (user_id,type,start_date,end_date,days,status) VALUES ('bob',$1,$2,$3,$4,'approved')`, [type, start, end, days])
  const seen = async () => (await call('GET', '/app-data', null, t.bob)).body.balances.bob[type]
  const ask = (start, end) => call('POST', '/leaves', { type, start, end }, t.bob)
  await add(`${year - 1}-06-01`, `${year - 1}-06-04`, 4)
  assert.equal((await seen()).used, 0, 'last year is not counted')
  await add(`${year - 1}-12-30`, `${year}-01-02`, 4)
  assert.equal((await seen()).used, 2, 'leave over New Year counts only this year')
  assert.match((await ask(`${year}-11-01`, `${year}-11-04`)).body.error, /only have 3 remaining/)
  assert.ok((await ask(`${year}-11-01`, `${year}-11-03`)).status < 300)
  assert.ok((await ask(`${year + 1}-02-01`, `${year + 1}-02-05`)).status < 300, 'next year starts fresh')
  assert.equal((await ask('soon', 'later')).status, 400)
  await db.query(`DELETE FROM leaves WHERE user_id='bob' AND type=$1`, [type])
})

test('corrections keep the original and handle holidays', async () => {
  const day = '2026-12-25'
  const fix = (body, token = t.admin) => call('PUT', `/attendance/carol/${day}`, body, token)
  const start = await phDays('carol')
  await shift('carol', day, 'b2', '07:30', '15:30')
  assert.equal((await fix({ inTime: '07:40', reason: 'x' }, t.carol)).status, 403)
  assert.equal((await fix({ inTime: '07:40', reason: ' ' })).status, 400)
  assert.equal((await fix({ inTime: '25:00', reason: 'x' })).status, 400)
  assert.equal((await fix({ inTime: '07:51', reason: 'No signal' })).status, 200)
  assert.equal((await fix({ inTime: '07:28', reason: 'Checked the camera' })).status, 200)
  const [rec] = await q('SELECT * FROM attendance WHERE user_id=$1 AND date=$2', ['carol', day])
  assert.deepEqual([rec.in_time, rec.branch_id, rec.is_late, rec.corrected, rec.ph_name], ['07:28', 'b2', false, true, 'Christmas Day'])
  assert.equal(await phDays('carol'), start + 1, 'one day only, however often it is corrected')
  assert.equal((await call('POST', `/attendance/carol/${day}/holiday`, {}, t.admin)).status, 409)
  assert.equal((await call('DELETE', `/attendance/carol/${day}`, { reason: 'Wrong person' }, t.admin)).status, 200)
  assert.equal(await phDays('carol'), start)
  const log = await q('SELECT old_time, new_time FROM attendance_changes WHERE user_id=$1 ORDER BY id', ['carol'])
  assert.deepEqual(log.map((r) => [r.old_time, r.new_time]), [[null, '07:51'], ['07:51', '07:28'], ['07:28', null]])
  assert.equal((await call('PUT', `/attendance/carol/${addDays(today, 1)}`, { inTime: '08:00', reason: 'x' }, t.admin)).status, 400)
})

test('a Monday in lieu always follows a Sunday holiday', () => {
  const day = (d) => new Date(d).getUTCDay()
  for (const [date, { name }] of Object.entries(SG_PUBLIC_HOLIDAYS)) {
    if (day(date) === 0) assert.ok(SG_PUBLIC_HOLIDAYS[addDays(date, 1)], `${date} has no Monday`)
    if (/in lieu/.test(name)) assert.ok(day(date) === 1 && SG_PUBLIC_HOLIDAYS[addDays(date, -1)], `${date} is not after a Sunday holiday`)
  }
})

test('only the manager decides leave', async () => {
  const [{ id }] = await q(`INSERT INTO leaves (user_id,type,start_date,end_date,days) VALUES ('carol','Annual Leave','2027-08-02','2027-08-02',1) RETURNING id`)
  assert.equal((await call('PUT', `/leaves/${id}/status`, { status: 'approved' }, t.alice)).status, 403)
  assert.equal((await call('PUT', `/leaves/${id}/status`, { status: 'approved' }, t.admin)).status, 200)
})

const everyDay = (startTime = '07:30') => [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, branchId: 'b1', startTime, endTime: '15:30' }))

test('usual week fills five weeks and respects changes', async () => {
  await db.query(`DELETE FROM schedules WHERE user_id='bob'`)
  const save = (days, replace, token = t.admin) => call('PUT', '/roster/usual/bob', { days, replace }, token)
  assert.equal((await save(everyDay(), false, t.alice)).status, 403)
  assert.equal((await save([{ weekday: 1, branchId: 'b1', startTime: 'x', endTime: '15:30' }], false)).status, 400)
  await shift('bob', addDays(today, 3), 'b2')
  await save(everyDay(), false)
  let r = await rosterOf('bob')
  assert.equal(r.length, 35)
  assert.equal(r[2].branch_id, 'b2', 'a shift added by hand is kept')
  assert.equal((await q('SELECT 1 FROM schedules WHERE user_id=$1 AND date <= $2', ['bob', today])).length, 0, 'today is untouched')

  const [{ id }] = await q('SELECT id FROM schedules WHERE user_id=$1 AND date=$2', ['bob', addDays(today, 5)])
  await call('DELETE', `/schedules/${id}`, null, t.admin)
  await save(everyDay('08:00'), false)
  r = await rosterOf('bob')
  assert.equal(r.length, 34, 'a removed day is not put back')
  assert.ok(!r.some((x) => x.d === addDays(today, 5)))

  await save(everyDay().filter((d) => d.weekday !== 1), true)
  r = await rosterOf('bob')
  assert.equal(r.length, 30)
  assert.ok(r.every((x) => x.source === 'usual' && x.branch_id === 'b1'))
})

test('clearing a usual week keeps shifts added by hand', async () => {
  await db.query(`DELETE FROM schedules WHERE user_id='bob'; DELETE FROM roster_skips WHERE user_id='bob'`)
  await shift('bob', addDays(today, 3), 'b2')
  const save = (days) => call('PUT', '/roster/usual/bob', { days, replace: false }, t.admin)
  await save(everyDay())
  assert.equal((await rosterOf('bob')).length, 35)
  assert.equal((await save([])).status, 200)
  const left = await rosterOf('bob')
  assert.deepEqual(left.map((r) => [r.d, r.source]), [[addDays(today, 3), 'manual']])
})

test('crew: set by the admin only, and not shown to colleagues', async () => {
  const set = (crew, token) => call('PUT', '/users/bob', { crew }, token)
  assert.equal((await set('kitchen', t.admin)).status, 200)
  assert.equal((await set('bar', t.admin)).status, 400)
  await set('service', t.bob)
  const crewSeenBy = async (token) => (await call('GET', '/app-data', null, token)).body.users.bob.crew
  assert.equal(await crewSeenBy(t.admin), 'kitchen')
  assert.equal(await crewSeenBy(t.carol), undefined)
})

test('swaps: offer, accept, undo and all the refusals', async () => {
  await db.query(`DELETE FROM usual_shifts; DELETE FROM roster_skips; DELETE FROM schedules WHERE date > '${today}'`)
  const [d2, d4, d6, d8] = [2, 4, 6, 8].map((n) => addDays(today, n))
  await call('PUT', '/roster/usual/bob', { days: everyDay().filter((d) => d.weekday === new Date(d2).getUTCDay()), replace: true }, t.admin)
  const mine = (await q('SELECT id FROM schedules WHERE user_id=$1 AND date=$2', ['bob', d2]))[0].id
  const hers = await shift('carol', d4, 'b2')
  const own = await shift('carol', d6)
  const alices = await shift('alice', d2, 'b2', '10:00', '20:00')
  await db.query(`INSERT INTO leaves (user_id,type,start_date,end_date,days,status) VALUES ('bob','Annual Leave',$1,$1,1,'approved')`, [d8])
  await shift('carol', d8)

  const { body: options } = await call('GET', `/swaps/options/${mine}`, null, t.bob)
  const carol = options.find((o) => o.userId === 'carol')
  assert.deepEqual(carol.shifts.map((s) => s.date), [d4, d6], 'days on leave are not offered')
  assert.deepEqual(options.find((o) => o.userId === 'alice').shifts.map((s) => s.date), [d2], 'same-day swaps are fine')
  assert.ok(!JSON.stringify(options).match(/\d\d:\d\d/), 'no shift times')
  assert.equal((await call('GET', `/swaps/options/${mine}`, null, t.carol)).status, 404)

  const ask = (a, b, token = t.bob) => call('POST', '/swaps', { shiftId: a, withShiftId: b }, token)
  assert.equal((await ask(hers, mine)).status, 409, 'cannot offer someone else\'s shift')
  const one = (await ask(mine, hers)).body.id
  const two = (await ask(mine, own)).body.id
  assert.equal((await ask(mine, hers)).status, 409)
  const act = (id, what, token) => call('POST', `/swaps/${id}/${what}`, {}, token)
  assert.equal((await act(one, 'accept', t.bob)).status, 403)
  assert.equal((await act(one, 'accept', t.alice)).status, 403)

  const both = await Promise.all([act(one, 'accept', t.carol), act(two, 'accept', t.carol)])
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], 'the same shift cannot be swapped twice')
  if (both[1].status === 200) { await act(two, 'undo', t.admin); const again = (await ask(mine, hers)).body.id; await act(again, 'accept', t.carol); t.swap = again } else t.swap = one
  const owner = async (id) => (await q('SELECT user_id FROM schedules WHERE id=$1', [id]))[0].user_id
  assert.deepEqual([await owner(mine), await owner(hers)], ['carol', 'bob'])

  await call('PUT', '/roster/usual/bob', { days: everyDay(), replace: true }, t.admin)
  const r = await rosterOf('bob')
  assert.ok(!r.some((x) => x.d === d2), 'the usual week does not bring back a swapped-away day')
  assert.equal(r.find((x) => x.d === d4).source, 'swap')

  assert.equal((await act(t.swap, 'undo', t.bob)).status, 403)
  assert.equal((await act(t.swap, 'undo', t.admin)).status, 200)
  assert.deepEqual([await owner(mine), await owner(hers)], ['bob', 'carol'])
  assert.equal((await act(t.swap, 'undo', t.admin)).status, 409)

  const same = (await ask(mine, alices)).body.id
  assert.equal((await act(same, 'accept', t.alice)).status, 200)
  assert.deepEqual([await owner(mine), await owner(alices)], ['alice', 'bob'])
  await act(same, 'undo', t.admin)

  const late = (await ask(mine, own)).body.id
  if (late) {
    await db.query(`UPDATE schedules SET start_time='05:00' WHERE id=$1`, [own])
    assert.match((await act(late, 'accept', t.carol)).body.error, /changed/)
  }
})

test('staff only receive their own swaps and no manager data', async () => {
  const { body } = await call('GET', '/app-data', null, t.alice)
  assert.ok(body.swaps.length && body.swaps.every((s) => s.fromUser === 'alice' || s.toUser === 'alice'))
  assert.deepEqual([body.usualWeeks, body.attendanceChanges], [{}, {}])
  assert.ok(!JSON.stringify(body.swaps).match(/"\d\d:\d\d"/))
})
