// What June may know about the SIGNED-IN visitor's own account (2026-12-21).
//
// Built after Christopher Joseph's chat: June could see his booking but not that
// he had no Plus, so she told him to look for a CANCEL button that his page does
// not show, and never mentioned SAVE WITH PLUS.
//
// READ ONLY. Nothing here cancels, charges or credits.
//
// ⚠️ The caller must pass the LIVE session's user id, never one stored on a chat.
// ⚠️ bookingOptions() mirrors app/api/account/cancel, lib/reschedule and the
// buttons on app/account/bookings. Those routes still decide; if their rules
// change, change this too or June will describe buttons that are not there.
// ⚠️ Every read error THROWS. "Couldn't check" must never read as "no bookings"
// or "no Plus" (June tells the visitor she can't see it instead).

import { plusActive, plusExpiresAtMs } from '@/lib/short-notice'
import { getPlusPricing, plusIntroEligible } from '@/lib/plus-pricing'
import { standingForEmail, cancelProtectionOn, type StandingLevel } from '@/lib/standing'
import { lateChangeMeter, type MeterLevel } from '@/lib/late-change-meter'

const TZ = 'America/Chicago'
const TEXT_US = 'text (832) 408-1631'

export interface OptionInput {
  status: string
  startISO: string
  endISO: string
  isBuyout: boolean
  isAcuity: boolean
  totalCents: number
  hasPlus: boolean
  protectionOn: boolean      // standing allows Plus cancellation protection
  meter: MeterLevel
}

export interface BookingOptions {
  can_cancel_online: boolean
  cancel_note: string
  can_move_online: boolean
  move_note: string
  join_plus_would_save_it: boolean
}

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`

// Pure — see scripts/test-june-account.mjs.
export function bookingOptions(b: OptionInput, now = Date.now()): BookingOptions {
  const none = (note: string): BookingOptions =>
    ({ can_cancel_online: false, cancel_note: note, can_move_online: false, move_note: note, join_plus_would_save_it: false })

  if (b.status === 'cancelled') return none('Already cancelled.')
  const start = Date.parse(b.startISO), end = Date.parse(b.endISO)
  if (end <= now) return none('This session is over.')
  if (start <= now) return none(`The session has already started, so it can't be cancelled or moved online. They can ${TEXT_US}.`)
  if (b.status !== 'confirmed') return none(`Not confirmed yet (still waiting on payment or approval), so there is nothing to cancel or credit online. They can ${TEXT_US}.`)

  const hours = (start - now) / 3_600_000
  const late = hours <= 48
  const full = usd(b.totalCents)
  const plusWorks = b.hasPlus && b.protectionOn

  if (b.isBuyout) {
    const move = `Full-studio bookings are moved by the team: ${TEXT_US}.`
    if (!late) return { can_cancel_online: true, cancel_note: `CANCEL on My Bookings returns the full ${full} as studio credit.`, can_move_online: false, move_note: move, join_plus_would_save_it: false }
    return none(`Inside 48 hours a full-studio cancellation carries a 25% late fee, and the other 75% comes back as studio credit. Plus does not change that. To cancel or move it, ${TEXT_US}.`)
  }

  const acuityMove = `This one was booked through the old scheduler, so the team has to move it: ${TEXT_US}.`
  if (!late) {
    return {
      can_cancel_online: true,
      cancel_note: `CANCEL on My Bookings returns the full ${full} as studio credit, which never expires.`,
      can_move_online: !b.isAcuity,
      move_note: b.isAcuity ? acuityMove : 'RESCHEDULE on My Bookings moves it to another time on the same set, same length, no extra charge.',
      join_plus_would_save_it: false,
    }
  }

  if (b.hasPlus && !b.protectionOn) {
    return none(`Inside 48 hours, and their Plus cancellation protection is paused right now, so changes go through the team: ${TEXT_US}.`)
  }
  if (plusWorks) {
    const ok = b.meter === 'red' ? ' Because of several recent last-minute changes, it is sent to the team as a request and is not done until they OK it.' : ''
    return {
      can_cancel_online: true,
      cancel_note: `They have Plus, so CANCEL on My Bookings works until the session starts and returns the full ${full} as studio credit.${ok}`,
      can_move_online: !b.isAcuity,
      move_note: b.isAcuity ? acuityMove : `They have Plus, so RESCHEDULE on My Bookings works until the session starts.${ok}`,
      join_plus_would_save_it: false,
    }
  }
  // Standard account inside 48h. Never pitch Plus where joining would not work.
  const saves = b.protectionOn && b.meter !== 'red'
  const base = 'Inside 48 hours without Plus: there is NO CANCEL or RESCHEDULE button, and a cancelled booking is not credited.'
  return {
    can_cancel_online: false,
    cancel_note: saves
      ? `${base} Their options: tap SAVE WITH PLUS on this booking in My Bookings to join Plus, then cancel for the full ${full} in studio credit before the session starts; or ${TEXT_US}.`
      : `${base} They can ${TEXT_US}.`,
    can_move_online: false,
    move_note: saves
      ? (b.isAcuity ? acuityMove : 'Joining Plus first (SAVE WITH PLUS in My Bookings) unlocks RESCHEDULE until the session starts.')
      : `They can ${TEXT_US}.`,
    join_plus_would_save_it: saves,
  }
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' })

const STANDING_NOTE: Partial<Record<StandingLevel, string>> = {
  warning: 'Rewards and short-notice booking are paused on this account.',
  probation: 'New bookings on this account need the team’s approval: they pick a time and send a request, and nothing is charged unless it is approved.',
  suspended: 'Booking is paused on this account.',
}

export async function loadAccountForJune(db: any, authUserId: string, now = Date.now()) {
  const { data: u, error: uErr } = await db.auth.admin.getUserById(authUserId)
  const email = String(u?.user?.email ?? '').trim().toLowerCase()
  if (uErr || !email) throw new Error(`account lookup failed: ${uErr?.message ?? 'no email'}`)

  const { data: cust, error: cErr } = await db.from('customers').select('id, pricing_overrides').eq('email', email).limit(1)
  if (cErr) throw new Error(cErr.message)
  const row = cust?.[0] ?? null
  const po = row?.pricing_overrides ?? null

  const nowISO = new Date(now).toISOString()
  // Same reach as /api/account/bookings: linked to the account, or made under its email.
  const or = [`auth_user_id.eq.${authUserId}`, ...(row ? [`customer_id.eq.${row.id}`] : [])].join(',')
  const [bk, cr, standing, meter] = await Promise.all([
    db.from('bookings')
      .select('start_time, end_time, status, total_amount, set_id, acuity_appointment_id, sets(name)')
      .or(or).neq('status', 'cancelled').gte('end_time', nowISO)
      .order('start_time', { ascending: true }).limit(8),
    db.from('credit_ledger').select('amount_cents, expires_at').eq('auth_user_id', authUserId),
    standingForEmail(db, email),
    lateChangeMeter(db, { authUserId, email }, now),
  ])
  if (bk.error) throw new Error(bk.error.message)
  if (cr.error) throw new Error(cr.error.message)

  const hasPlus = plusActive(po)
  const protectionOn = cancelProtectionOn(standing)
  const creditCents = (cr.data ?? []).reduce((s: number, r: any) =>
    r.expires_at && Date.parse(r.expires_at) < now ? s : s + Number(r.amount_cents || 0), 0)

  const bookings = (bk.data ?? []).map((b: any) => ({
    set: b.set_id ? (b.sets?.name ?? 'Set') : 'Full Studio',
    date: day(b.start_time),
    time: `${time(b.start_time)} to ${time(b.end_time)}`,
    status: b.status,
    value: usd(Math.round(Number(b.total_amount || 0) * 100)),
    ...bookingOptions({
      status: b.status, startISO: b.start_time, endISO: b.end_time,
      isBuyout: b.set_id == null, isAcuity: !!b.acuity_appointment_id,
      totalCents: Math.round(Number(b.total_amount || 0) * 100),
      hasPlus, protectionOn, meter: meter.level,
    }, now),
  }))

  let plus: Record<string, any>
  if (hasPlus) {
    const exp = plusExpiresAtMs(po)
    plus = { member: true, active_through: exp ? day(new Date(exp).toISOString()) : 'no end date', auto_renew: !!po?.plus_auto_renew }
  } else {
    const pricing = await getPlusPricing(db)
    let intro = pricing.isIntro
    if (intro) {
      const { data: prof } = await db.from('customer_profiles').select('phone').eq('id', authUserId).maybeSingle()
      intro = await plusIntroEligible(db, { email, phones: [prof?.phone] })
    }
    plus = { member: false, price_for_this_person_per_year: usd(intro ? pricing.introCents : pricing.standardCents) }
  }

  return {
    plus,
    studio_credit: usd(Math.max(0, creditCents)),
    ...(STANDING_NOTE[standing.level] ? { account_note: STANDING_NOTE[standing.level] } : {}),
    upcoming_bookings: bookings,
  }
}
