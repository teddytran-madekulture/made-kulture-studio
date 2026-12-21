// node scripts/test-june-account.mjs — June's account lookup (lib/agent/account-lookup.ts)
// Real rule code (standing, short-notice), fake database. No network.
import { createRequire } from 'module'
import { readFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
const require = createRequire(import.meta.url)
const ts = require('typescript')
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let meterLevel = 'green'
const stub = {
  '@/lib/plus-pricing': { getPlusPricing: async () => ({ introCents: 9900, standardCents: 14900, isIntro: true }), plusIntroEligible: async () => true },
  '@/lib/late-change-meter': { lateChangeMeter: async () => ({ level: meterLevel }) },
}
const cache = {}
function load(id) {
  if (stub[id]) return stub[id]
  if (!id.startsWith('@/')) return require(id)
  if (cache[id]) return cache[id]
  const js = ts.transpileModule(readFileSync(path.join(root, id.slice(2) + '.ts'), 'utf8'), { compilerOptions: { module: 'commonjs', target: 'es2020' } }).outputText
  const m = { exports: {} }; cache[id] = m.exports
  new Function('require', 'module', 'exports', js)(load, m, m.exports)
  return (cache[id] = m.exports)
}
const { bookingOptions, loadAccountForJune } = load('@/lib/agent/account-lookup')
let fail = 0
const ok = (name, cond) => { console.log(cond ? 'ok  ' : 'FAIL', name); if (!cond) fail++ }

const now = Date.parse('2026-12-21T16:49:00Z')            // Mon 10:49 AM Houston
const at = (startH, extra = {}) => ({ status: 'confirmed', startISO: new Date(now + startH * 36e5).toISOString(), endISO: new Date(now + (startH + 2) * 36e5).toISOString(), isBuyout: false, isAcuity: false, totalCents: 8000, hasPlus: false, protectionOn: true, meter: 'green', ...extra })
const o = (h, e) => bookingOptions(at(h, e), now)

let r = o(11 / 60)
ok('Christopher: no Plus, 11 min out, no button, Plus saves it', !r.can_cancel_online && !r.can_move_online && r.join_plus_would_save_it && /SAVE WITH PLUS/.test(r.cancel_note) && /\$80\.00/.test(r.cancel_note))
r = o(11 / 60, { hasPlus: true }); ok('Plus inside 48h: can cancel and move', r.can_cancel_online && r.can_move_online && !r.join_plus_would_save_it)
r = o(72); ok('72h out, no Plus: can cancel and move', r.can_cancel_online && r.can_move_online)
r = o(72, { isAcuity: true }); ok('Acuity 72h: cancel yes, move no', r.can_cancel_online && !r.can_move_online)
r = o(10, { isBuyout: true }); ok('Buyout inside 48h: 25% fee, no Plus pitch', !r.can_cancel_online && /25%/.test(r.cancel_note) && !r.join_plus_would_save_it)
r = o(10, { hasPlus: true, protectionOn: false }); ok('Plus paused: no', !r.can_cancel_online && /paused/.test(r.cancel_note))
r = o(10, { protectionOn: false }); ok('Probation, no Plus: never pitch Plus', !r.join_plus_would_save_it && !/SAVE WITH PLUS/.test(r.cancel_note))
r = o(10, { meter: 'red' }); ok('Red meter, no Plus: never pitch Plus', !r.join_plus_would_save_it)
r = o(10, { hasPlus: true, meter: 'red' }); ok('Red meter, Plus: says needs OK', /request/.test(r.cancel_note))
r = o(-0.5); ok('Started: no', !r.can_cancel_online && /already started/.test(r.cancel_note))
r = o(72, { status: 'pending_payment' }); ok('Unpaid hold: no credit', !r.can_cancel_online)

// Loader, against a fake database
function fakeDb({ po = null, incidents = [], bookings = [], credit = [], bookingsError = null } = {}) {
  const calls = []
  const rows = { customers: [{ id: 'c1', pricing_overrides: po, banned: false, suspended_until: null }], customer_incidents: incidents, bookings, credit_ledger: credit, customer_profiles: [{ phone: '1' }], studio_settings: [] }
  return { calls, auth: { admin: { getUserById: async id => ({ data: { user: { email: `${id}@X.com` } } }) } },
    from(t) { const q = new Proxy({}, { get: (_, k) => {
      if (k === 'then') return (res) => res({ data: rows[t], error: t === 'bookings' ? bookingsError : null })
      if (k === 'maybeSingle') return async () => ({ data: rows[t][0] ?? null, error: null })
      return (...a) => { calls.push([t, k, ...a]); return q } } }); return q } }
}
const bk = { start_time: '2026-12-21T17:00:00Z', end_time: '2026-12-21T19:00:00Z', status: 'confirmed', total_amount: 80, set_id: 's', acuity_appointment_id: null, sets: { name: 'Set C' } }
let db = fakeDb({ bookings: [bk], credit: [{ amount_cents: 2500 }, { amount_cents: 900, expires_at: '2026-01-01T00:00:00Z' }] })
let a = await loadAccountForJune(db, 'u1', now)
ok('Loader: Houston time, not UTC', a.upcoming_bookings[0].time === '11:00 AM to 1:00 PM' && /Mon, Dec 21/.test(a.upcoming_bookings[0].date))
ok('Loader: no Plus, $99, expired credit ignored', a.plus.member === false && a.plus.price_for_this_person_per_year === '$99.00' && a.studio_credit === '$25.00')
ok('Loader: only this account is read', db.calls.some(c => c[0] === 'bookings' && c[1] === 'or' && c[2] === 'auth_user_id.eq.u1,customer_id.eq.c1') && db.calls.some(c => c[0] === 'credit_ledger' && c[1] === 'eq' && c[3] === 'u1') && db.calls.some(c => c[0] === 'customers' && c[1] === 'eq' && c[3] === 'u1@x.com'))
a = await loadAccountForJune(fakeDb({ po: { plus: true, plus_expires_at: '2027-12-01T18:00:00Z' }, bookings: [bk] }), 'u1', now)
ok('Loader: Plus member can cancel', a.plus.member && a.upcoming_bookings[0].can_cancel_online)
a = await loadAccountForJune(fakeDb({ incidents: [{ customer_id: 'c1', occurred_on: '2026-11-15', severity: 'serious', points: 6 }], bookings: [bk] }), 'u1', now)
ok('Loader: probation noted, incident details never exposed', /approval/.test(a.account_note) && !/incident|points|serious/i.test(JSON.stringify(a)))
let threw = false; try { await loadAccountForJune(fakeDb({ bookingsError: { message: 'x' } }), 'u1', now) } catch { threw = true }
ok('Loader: a failed read throws instead of "no bookings"', threw)
console.log(fail ? `${fail} FAILED` : 'all passed'); process.exit(fail ? 1 : 0)
