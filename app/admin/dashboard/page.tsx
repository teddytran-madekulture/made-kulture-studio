'use client'
import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import { AGREEMENT_KEYS, DEFAULT_SET_AGREEMENT, DEFAULT_STUDIO_AGREEMENT } from '@/lib/agreements'
import { useIsMobile } from '@/lib/use-is-mobile'
import ReviewSettingsCard from '@/components/ReviewSettingsCard'
import AppleSecretBanner from '@/components/AppleSecretBanner'
import AdminCardCharge from '@/components/AdminCardCharge'
import AddSetModal from '@/components/AddSetModal'
import AddChargeModal from '@/components/AddChargeModal'
import OvertimeModal from '@/components/OvertimeModal'
import GuestCountModal from '@/components/GuestCountModal'
import StandingPanel, { StandingChip, QuickIncidentPrompt } from '@/components/admin/StandingPanel'
import CreditPanel from '@/components/admin/CreditPanel'
import { BlockTimeModal, ClosureDetailModal, CLOSED_BG, datesCovered, type Occurrence, type SetOpt, type BlockPrefill } from '@/components/BlockTime'
import { bookingHourToISO } from '@/lib/booking-times'
// ⚠️ lib/guest-rate is deliberately dependency-free so this client component can
// share the API routes' pricing instead of keeping a fourth copy of the rate
// table. Do not import from lib/extensions here — that one pulls in Supabase.
import { RATE_BY_NAME, guestSurchargePerHourOf, guestFeePerHourOf, effectiveHourlyRate } from '@/lib/guest-rate'
import ArrowUpRight from '@/components/ArrowUpRight'
import BalancesBadge from '@/components/BalancesBadge'
import { chiPlusDays } from '@/lib/short-notice'

// ── Types ──────────────────────────────────────────────────────────────────────

interface StudioSet {
  id: string
  name: string
  slug: string | null
  description: string | null
  rate_per_hour: number
  min_hours: number | null
  capacity: number
  features: string[]
  photo_url: string | null
  dimensions: string | null
  sort_order: number | null
  category: string | null
  accent_gradient: string | null
  is_active: boolean
}

interface SetDraft {
  name: string
  slug: string
  description: string
  rate_per_hour: string
  min_hours: string
  capacity: string
  features: string
  photo_url: string
  dimensions: string
  sort_order: string
  category: string
  accent_gradient: string
  is_active: boolean
}

const EMPTY_SET_DRAFT: SetDraft = {
  name: '', slug: '', description: '', rate_per_hour: '40', min_hours: '1',
  capacity: '5', features: '', photo_url: '', dimensions: '', sort_order: '100',
  category: 'standard', accent_gradient: '', is_active: true,
}

interface Booking {
  id: string
  start_time: string
  end_time: string
  status: 'confirmed' | 'cancelled' | 'completed' | 'no_show'
  total_amount: number
  notes: string | null
  source: string
  created_at: string
  square_payment_id: string | null
  square_card_on_file_id: string | null
  guest_count: number | null
  guest_fee_amount: number | null
  // Non-member surcharge as sold, for the ORIGINAL window (migration 100).
  // null = a pre-migration row whose rate could not be inferred.
  guest_surcharge_amount: number | null
  customer_id: string | null
  checked_in_at: string | null
  checked_out_at: string | null
  arrived_guest_count: number | null
  cleaning_status: 'charged' | 'waived' | null
  // Visit history, attached client-side from the API's `visits` map (lib/visits.ts).
  visit?: { n: number; prevStart: string | null; prevSet: string | null } | null
  // Account standing, only when BELOW good (migration 109, /api/admin/bookings).
  standing?: { level: string; points: number } | null
  // Active Plus membership, attached client-side from the API's `plus` map.
  plus?: { comp: boolean } | null
  sets: { name: string; rate_per_hour?: number | null } | null
  // The hourly set rate this row was SOLD at (migration 154); null on older rows.
  hourly_rate?: number | null
  customers: { name: string; email: string; phone: string; status?: string; banned?: boolean; square_customer_id?: string | null } | null
  booking_add_ons?: {
    id?: string
    quantity: number
    rate: number
    paid?: boolean
    // `label` says what a NON-equipment line is (a guest overage, a one-off fee).
    // Before migration 094 there was no such column and those lines rendered as
    // the literal word "Item" — see addOnName().
    label?: string | null
    // Migration 183: set when someone OTHER than the booker paid for this line.
    payer_name?: string | null
    square_order_id?: string | null
    square_payment_link_id?: string | null
    equipment: { name: string } | null
  }[]
}

// What to call a charge line. Equipment names itself; everything else leans on
// the stored label, and only falls back to "Item" for rows written before
// migration 094 (which are exactly the ones nobody could identify).
function addOnName(a: { label?: string | null; equipment: { name: string } | null }): string {
  return a.equipment?.name || (a.label ?? '').trim() || 'Item'
}

// ── Booking Detail action buttons (regrouped 2026-11-08) ─────────────────────
// Colour has a MEANING, not a per-button tint: white = the main action, gold =
// moves money, plain outline = everything else, red = destructive. Cancel and
// No-show live at the very bottom after a gap so they're hard to hit by accident.
type ActTone = 'primary' | 'money' | 'plain' | 'danger'
function actStyle(tone: ActTone, span2 = false): React.CSSProperties {
  const base: React.CSSProperties = {
    padding: '11px 8px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 10.5,
    letterSpacing: '0.13em', textAlign: 'center', lineHeight: 1.35, gridColumn: span2 ? '1 / -1' : undefined,
  }
  if (tone === 'primary') return { ...base, background: '#fff', border: 'none', color: '#080808', fontWeight: 600, fontSize: 11, padding: '12px' }
  if (tone === 'money')   return { ...base, background: 'rgba(212,168,67,0.10)', border: '1px solid rgba(212,168,67,0.4)', color: '#e6c07a' }
  if (tone === 'danger')  return { ...base, background: 'transparent', border: '1px solid rgba(255,100,100,0.35)', color: '#ff7b7b' }
  return { ...base, background: 'transparent', border: '1px solid rgba(255,255,255,0.18)', color: '#fff' }
}
const actGroup: React.CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }
function ActLabel({ children }: { children: React.ReactNode }) {
  return <div style={{ fontFamily: '"JetBrains Mono", ui-monospace, monospace', fontSize: 10, letterSpacing: '0.2em', color: 'rgba(255,255,255,0.35)', margin: '22px 0 8px' }}>{children}</div>
}

// One line of "what to pull off the shelf". Empty string when there's nothing.
//
// ⚠️ This is the fix for a real gap: equipment on a booking used to be visible ONLY
// inside the expanded row of the list view, so nothing told the owner to have the gear
// ready — not the calendar, not an email, not a reminder. It reads the SAME
// booking_add_ons rows as GEAR TO PREP, which matters because gear arrives by two
// different routes (the customer adding it at checkout, or an admin adding it after
// with + ADD CHARGE) and they both write that one table. Rendering from it directly
// means these surfaces can never disagree with each other or go stale.
//
// Equipment only — a waived/unpaid free-form CHARGE is not something you go and fetch.
function gearSummary(b: Booking): string {
  return (b.booking_add_ons ?? [])
    .filter(a => a.equipment?.name)
    .map(a => `${a.equipment!.name}${a.quantity > 1 ? ` ×${a.quantity}` : ''}`)
    .join(', ')
}

// The customer's checkout note, flattened to one line for the calendar surfaces.
//
// ⚠️ Same gap as gearSummary above, found 2026-09-26: a note typed at checkout
// ("we want the white wall on Set C") was stored on every row of the order but shown
// ONLY in the expanded list row and the detail panel. Nothing on Day / Week / Agenda
// (what the phone PWA opens on) said a note existed, so it was missed on a live
// booking. Reads b.notes directly — the same field the detail panel shows — so the
// two can never disagree. The full text is one tap away in the detail panel.
function noteSummary(b: Booking, max = 90): string {
  const t = (b.notes ?? '').replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t
}

// "Have they been here before?" (2026-09-27). Teddy kept asking guests at the
// door, to decide whether to give the orientation. FIRST VISIT is the loud one on
// purpose — it is the cue to act. Counts come from lib/visits.ts (sessions that
// happened or are booked; one multi-set order = one visit). ⚠️ Only as good as
// the history available: visits from before the Acuity sync (2026-02-14) are added
// from customer_prior_visits once /api/admin/visit-history?apply=1 has been run.
let REGULAR_AT = 5
function visitOrdinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100
  return n + (s[(v - 20) % 10] || s[v] || s[0])
}
function visitTag(b: Booking): { label: string; color: string; bg: string; border: string } | null {
  const v = b.visit
  if (!v) return null
  if (v.n === 1) return { label: 'FIRST VISIT', color: '#e6c07a', bg: 'rgba(230,192,122,0.14)', border: 'rgba(230,192,122,0.55)' }
  if (v.n >= REGULAR_AT) return { label: `REGULAR · ${visitOrdinal(v.n)}`, color: '#8fe0ae', bg: 'rgba(143,224,174,0.10)', border: 'rgba(143,224,174,0.4)' }
  return { label: `${visitOrdinal(v.n).toUpperCase()} VISIT`, color: 'rgba(255,255,255,0.6)', bg: 'rgba(255,255,255,0.05)', border: 'rgba(255,255,255,0.2)' }
}
// Renders the standing chip too (below good standing only), so every place that
// shows a visit tag also shows who is on warning/probation/suspended.
function VisitChip({ b, size = 9 }: { b: Booking; size?: number }) {
  const t = visitTag(b)
  const st = b.standing ? <StandingChip level={b.standing.level} points={b.standing.points} size={size} /> : null
  const pl = b.plus ? (
    <span title={b.plus.comp ? 'Plus member (comped)' : 'Plus member'}
      style={{ fontSize: size, fontWeight: 800, letterSpacing: '0.08em', color: '#080808', background: '#d4a843', border: '1px solid #d4a843', padding: size <= 8 ? '0 4px' : '1px 6px', whiteSpace: 'nowrap', lineHeight: 1.4 }}>
      PLUS
    </span>
  ) : null
  if (!t) return (pl || st) ? <>{pl}{st}</> : null
  return (<>
    {pl}
    <span title={b.visit?.prevStart ? `Last here ${new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(b.visit.prevStart))}${b.visit.prevSet ? ` · ${b.visit.prevSet}` : ''}` : 'First time at the studio'}
      style={{ fontSize: size, fontWeight: 700, letterSpacing: '0.08em', color: t.color, background: t.bg, border: `1px solid ${t.border}`, padding: size <= 8 ? '0 4px' : '1px 6px', whiteSpace: 'nowrap', lineHeight: 1.4 }}>
      {t.label}
    </span>
    {st}
  </>)
}
function visitSummary(b: Booking): string {
  const v = b.visit
  if (!v) return '—'
  if (v.n === 1) return 'First visit · give the orientation'
  const last = v.prevStart ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(v.prevStart)) : null
  return `${visitOrdinal(v.n)} visit${last ? ` · last here ${last}${v.prevSet ? ` (${v.prevSet})` : ''}` : ''}`
}

interface EmailSetting {
  key: string
  label: string
  description: string
  defaultSubject: string
  enabled: boolean
  subject: string | null
}

interface CustomerResult {
  id: string
  name: string
  email: string
  phone: string
  squareCustomerId: string | null
  squareCardId: string | null
  hasCardOnFile: boolean
}

interface CustomerListItem {
  id: string
  name: string
  email: string
  phone: string
  status: string
  banned: boolean
  createdAt: string
  totalBookings: number
  confirmedBookings: number
  totalSpend: number
  hasCustom?: boolean
  customTags?: string[]
}

interface CustomerNote {
  id: string
  note: string
  tag: string
  created_at: string
}

interface PricingOverrides {
  hourly_rate?: number | null
  equipment_discount_percent?: number | null
  sets?: Record<string, number | null>
  comp_no_card?: boolean   // $0 bookings skip the card entirely
  short_notice?: boolean            // allow BOOKING inside the 48-hr advance window
  short_notice_until?: string | null // optional expiry date (YYYY-MM-DD); blank = until turned off
  short_notice_expires_at?: string | null // precise timed booking window (ISO)
  short_notice_view?: boolean       // allow VIEWING availability inside the 48-hr window (see-only)
  plus?: boolean                    // Plus membership active
  plus_started_at?: string | null
  plus_expires_at?: string | null   // ISO; membership renewal/expiry
  plus_auto_renew?: boolean
  plus_comp?: boolean               // comped (admin-granted, no charge)
  plus_renewal_suspended?: boolean  // abuse hold — cron skips renewal until lifted
}

interface EditSnapshot { id: string; start_time: string; end_time: string; setName: string; notes: string }

interface CustomerDetailData {
  id: string
  name: string
  email: string
  phone: string
  status: string
  banned: boolean
  pricingOverrides: PricingOverrides | null
  createdAt: string
  squareCustomerId: string | null
  acuityClientId: string | null
  altEmails: string[]
  altPhones: string[]
  altNames: string[]
  // false = no website account, null = lookup failed (see api/admin/customers/[id])
  account?: { email: string; createdAt: string; confirmed: boolean; provider: string | null } | null | false
  bookings: any[]
  notes: CustomerNote[]
}

interface SquareCard {
  id: string
  brand: string
  last4: string
  expMonth: number
  expYear: number
  squareCustomerId?: string  // Square profile that OWNS this card (charge must pair card + owner)
  prepaidType?: string | null  // 'PREPAID' | 'NOT_PREPAID' | 'UNKNOWN'
  cardType?: string | null     // 'CREDIT' | 'DEBIT' | ...
}

// A studio tour request (table `tour_requests`). Not a booking: no set, no money,
// 30 minutes. Only an APPROVED tour reaches the Google Calendar, so a pending one
// exists nowhere visual until it is rendered here.
interface TourRequest {
  id: string
  name: string
  phone: string
  email: string | null
  purpose: string | null
  start_time: string
  end_time: string
  status: string          // pending | approved | declined | cancelled
  is_custom: boolean      // true = outside the open windows; the studio must be opened for it
  decision_token: string  // same token the approve/decline text link carries
  cancel_token: string | null
  created_at: string
}

// ── Constants ──────────────────────────────────────────────────────────────────

// Fallbacks for first paint only — the component swaps in the live `sets` table
// (see liveSets) so a new room or a Set Drop appears without a code change.
const DEFAULT_SETS = [
  { id: 'set-a', name: 'Set A' }, { id: 'set-b', name: 'Set B' },
  { id: 'set-c', name: 'Set C' }, { id: 'set-d', name: 'Set D' },
  { id: 'concrete', name: 'Concrete' }, { id: 'vintage', name: 'Vintage' },
  { id: 'cottage', name: 'Cottage' }, { id: 'watering-hole', name: 'The Watering Hole' },
  { id: 'the-tank', name: 'The Tank' },
  { id: 'studio-one', name: 'Studio One' }, { id: 'studio', name: 'Full Studio Takeover' },
]

const DEFAULT_CAL_SETS = ['Set A', 'Set B', 'Set C', 'Set D', 'Concrete', 'Vintage', 'Cottage', 'The Watering Hole', 'The Tank', 'Studio One']
const TIME_SLOTS = Array.from({ length: 27 }, (_, i) => 9 + i * 0.5)  // 9:00 – 22:00 in 30-min steps
// Off-hours. Same 30-minute decimal-hour units as TIME_SLOTS, but the whole
// clock — an admin booking an after-hours buyout is not bound by the public
// 9 AM – 10 PM window. ADMIN SURFACES ONLY; the customer booking flow still
// offers TIME_SLOTS and nothing here widens it.
const ANY_TIME_SLOTS = Array.from({ length: 48 }, (_, i) => i * 0.5)  // 0:00 – 23:30
const inBusinessHours = (h: number) => h >= 9 && h <= 22
// Pull an off-hours value back into the business-hours list. Used when the
// off-hours toggle is switched OFF — a <select> whose value has no matching
// <option> renders the FIRST option instead, so leaving it would silently move
// the session on the next save.
const clampToBusiness = (h: number) => Math.min(22, Math.max(9, Math.round(h * 2) / 2))
// End-time options in CHRONOLOGICAL order from the start, wrapping past
// midnight — so a 8:30 PM start reads 9:00 PM, 9:30, 10:00 … 11:30 PM, then
// 12:00 AM (next day). Sorting these by raw number instead buries every
// same-evening option under a full day of next-day ones, because 0:30 < 20.5.
const rotateFrom = (slots: number[], start: number) =>
  slots.filter(h => h !== start).sort((a, b) => ((a - start + 24) % 24) - ((b - start + 24) % 24))
// ⚠️ Was a local table that had already drifted — it was missing 'The Tank',
// which every other copy priced at 75. Now the shared one. See lib/guest-rate.ts.
const DEFAULT_SET_RATES: Record<string, number> = RATE_BY_NAME

// The LIST rate for a set plus the per-hour guest surcharge THIS booking was
// sold at, so the modal quotes a guest booking at the price its customer
// actually pays. Without it the modal read "@ $40/hr" on a $50/hr booking and,
// worse, priced added time $10/hr light.
//
// ⚠️ Must be used on BOTH sides of editDiff — here and in the editOrigTotal
// snapshot in openEdit(). If only one side learns about the surcharge, an
// untouched booking stops subtracting to zero and the modal invents a
// difference on a booking nobody changed. That exact bug cost a real booking
// $25 in August; see the editDiff comment.
//
// ⚠️ Per-customer rate overrides are not applied here — the dashboard does not
// load pricing_overrides. That is unchanged from before (SET_RATES ignored them
// too), and it cancels out of editDiff as long as both sides agree. The server
// is the authority on what any button actually charges.
// 2026-10-09: the rate a row was SOLD at (hourly_rate) wins when the set is the
// booking's own; otherwise the live list rate. ⚠️ Only for the booking's OWN set:
// moving it to another set in the edit form must price at THAT set's rate.
const effectiveRateFor = (setName: string, b: Booking | null, rates: Record<string, number> = DEFAULT_SET_RATES) => {
  const own = !!b && b.sets?.name === setName
  const sold = own ? Number(b!.hourly_rate) : 0
  const base = sold > 0 ? sold : (rates[setName] ?? DEFAULT_SET_RATES[setName] ?? 40)
  return base + (b ? guestSurchargePerHourOf(b) + guestFeePerHourOf(b) : 0)
}
const SLOT_H     = 44    // px per 30-min slot → 88px/hr
const CAL_START  = 9
const CAL_END    = 22
const SLOTS_N    = (CAL_END - CAL_START) * 2  // 26
const TIME_COL   = 64   // px
const SET_COL    = 134  // px per set column
// Tours get their OWN lane rather than a band across the columns. A tour is only
// offered during a window where a shoot is already booked, so overlapping a
// booking is the NORMAL case — a full-width band hid whichever one painted lower.
const TOUR_COL   = 140  // px — wide enough for a name plus '3:00 PM · NEEDS YOU'

const HOURS = Array.from({ length: 14 }, (_, i) => i + 9)

// ── Helpers ────────────────────────────────────────────────────────────────────

function localHour(iso: string): number {
  const t = new Date(iso).toLocaleTimeString('en-US', {
    hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Chicago',
  })
  const [h, m] = t.split(':').map(Number)
  return h + m / 60
}

function localDateStr(iso: string): string {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' })
}

function todayStr(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' })
}

function addDays(dateStr: string, n: number): string {
  const d = new Date(dateStr + 'T12:00:00')
  d.setDate(d.getDate() + n)
  return d.toLocaleDateString('en-CA', { timeZone: 'America/Chicago' })
}

function fmtCalHeader(dateStr: string): string {
  const d = new Date(dateStr + 'T12:00:00')
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
}

// 0 = Sunday … 6 = Saturday (in the studio's timezone)
function dowIndex(dateStr: string): number {
  const wd = new Date(dateStr + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/Chicago' })
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(wd)
}
function weekStart(dateStr: string): string { return addDays(dateStr, -dowIndex(dateStr)) }
function weekLabel(dateStr: string): string {
  const s = weekStart(dateStr), e = addDays(s, 6)
  const f = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return `${f(s)} – ${f(e)}`
}
function monthLabel(dateStr: string): string {
  return new Date(dateStr + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
}
function addMonths(dateStr: string, n: number): string {
  const d = new Date(dateStr + 'T12:00:00'); d.setMonth(d.getMonth() + n)
  return d.toLocaleDateString('en-CA', { timeZone: 'America/Chicago' })
}
// 42 date strings (6 weeks) covering the month grid that contains dateStr.
function monthGridDates(dateStr: string): string[] {
  const first = dateStr.slice(0, 8) + '01'
  const gridStart = addDays(first, -dowIndex(first))
  const all = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i))
  // Drop a trailing week that is entirely next month (most months need 5 rows, not 6).
  return all.slice(35, 42).every(d => d.slice(0, 7) !== dateStr.slice(0, 7)) ? all.slice(0, 35) : all
}
function shortDayLabel(dateStr: string): string {
  return new Date(dateStr + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}

function fmt12(h: number) {
  const hour = Math.floor(h)
  const mins = h % 1 !== 0 ? '30' : '00'
  const ampm = hour >= 12 ? 'PM' : 'AM'
  const h12  = hour % 12 === 0 ? 12 : hour % 12
  return `${h12}:${mins} ${ampm}`
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Chicago',
  })
}

function fmtTime(iso: string) {
  return new Date(iso).toLocaleTimeString('en-US', {
    hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'America/Chicago',
  })
}

function fmtDuration(startIso: string, endIso: string): string {
  const h = localHour(endIso) - localHour(startIso)
  return h === Math.floor(h) ? `${h} hr${h !== 1 ? 's' : ''}` : `${h} hrs`
}

function tomorrow() {
  return chiPlusDays(1) // Houston time (2026-11-24)
}

function cardLabel(c: SquareCard) {
  const prepaid = c.prepaidType === 'PREPAID' ? '  · PREPAID' : ''
  return `${c.brand?.replace('_', ' ')} **** ${c.last4}  (exp ${c.expMonth}/${c.expYear})${prepaid}`
}

// Offset computed for the date rather than assumed — see lib/booking-times.
const hourToISO = bookingHourToISO

// An off-hours session can run past midnight (10 PM – 1 AM). The modal collects
// ONE date, so an end at or before the start means the next calendar day —
// without this the end timestamp lands BEFORE the start and the row is garbage.
function endHourToISO(date: string, startHour: number, endHour: number): string {
  return hourToISO(endHour <= startHour ? addDays(date, 1) : date, endHour)
}
// 2026-10-07: money still owed on a booking — unpaid charge lines (e.g. a
// payment link texted from Manual Booking). total_amount only counts money
// that has actually come in, so a link booking reads $0 until it's paid; show
// "$400 pending" instead of a bare $0.
function pendingOf(b: { booking_add_ons?: { rate?: number | null; quantity?: number | null; paid?: boolean | null }[] | null }): number {
  return (b.booking_add_ons ?? []).filter(a => !a.paid).reduce((s, a) => s + Number(a.rate || 0) * Number(a.quantity || 1), 0)
}
function moneyLabel(b: { total_amount?: number | null; booking_add_ons?: any[] | null }): string {
  const total = Number(b.total_amount || 0)
  const pending = pendingOf(b)
  if (pending > 0 && total === 0) return `$${pending.toLocaleString()} pending`
  if (pending > 0) return `$${total.toLocaleString()} + $${pending.toLocaleString()} pending`
  return `$${total.toLocaleString()}`
}

function spanHours(startHour: number, endHour: number): number {
  return endHour <= startHour ? endHour + 24 - startHour : endHour - startHour
}

// How far past its booked end did this session actually run?
//
// Reads the real checkout stamp when there is one; for a session still open,
// the clock right now. Safe against the auto-checkout cron, which stamps
// checked_out_at to EXACTLY end_time when a guest never checked out — that
// lands on 0 minutes over rather than inventing an overrun.
function overrunMinutes(b: Booking): number {
  if (b.status === 'cancelled') return 0
  const end = Date.parse(b.end_time)
  if (!Number.isFinite(end)) return 0
  if (b.checked_out_at) {
    return Math.max(0, Math.round((Date.parse(b.checked_out_at) - end) / 60000))
  }
  // No checkout yet: only counts as running over if they actually showed up.
  if (!b.checked_in_at) return 0
  // More than an hour past the end with no checkout is a FORGOTTEN checkout,
  // not a 7-hour overrun (2026-10-02: a guest showed "RAN 428 MIN OVER"). Same
  // 1-hour rule as cron/auto-checkout, which later stamps checkout = end time.
  const over = Math.round((Date.now() - end) / 60000)
  if (over > 60) return 0
  return Math.max(0, over)
}

function getNowHour(): number {
  const t = new Date().toLocaleTimeString('en-US', {
    hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Chicago',
  })
  const [h, m] = t.split(':').map(Number)
  return h + m / 60
}

// ── Style atoms ────────────────────────────────────────────────────────────────

const inputStyle: React.CSSProperties = {
  background: 'transparent',
  border: '1px solid rgba(255,255,255,0.15)',
  color: '#fff',
  padding: '10px 14px',
  fontSize: 13,
  fontFamily: 'Inter, sans-serif',
  outline: 'none',
  width: '100%',
}

const labelStyle: React.CSSProperties = {
  fontFamily: 'Inter, sans-serif',
  fontSize: 10,
  fontWeight: 500,
  letterSpacing: '0.15em',
  color: 'rgba(255,255,255,0.35)',
  marginBottom: 8,
  display: 'block',
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label style={labelStyle}>{label}</label>
      {children}
    </div>
  )
}

function Detail({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 10, fontWeight: 500, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.35)', marginBottom: 4 }}>{label}</div>
      <div style={{ fontFamily: mono ? 'monospace' : 'Inter, sans-serif', fontSize: 13, color: 'rgba(255,255,255,0.85)', wordBreak: 'break-all' }}>{value}</div>
    </div>
  )
}

// ── Main Component ─────────────────────────────────────────────────────────────

// ── Sidebar item helpers (keep in step with components/AdminShell.tsx) ──
const NAV_DIM = 'rgba(255,255,255,0.45)'
function navHdr(label: string) {
  return <div style={{ padding: '14px 12px 6px 14px', color: 'rgba(255,255,255,0.25)', fontFamily: 'Inter, sans-serif', fontSize: 10, fontWeight: 600, letterSpacing: '0.15em' }}>{label}</div>
}
function navLink(href: string, icon: string, label: string, color?: string, badge?: React.ReactNode) {
  return (
    <a key={href} href={href} style={{
      width: '100%', display: 'flex', alignItems: 'center', gap: 10, boxSizing: 'border-box' as const,
      background: 'transparent', borderLeft: '2px solid transparent', textDecoration: 'none',
      padding: '9px 12px', fontFamily: 'Inter, sans-serif', fontSize: 13, color: color || NAV_DIM,
    }}>
      <span style={{ width: 16, textAlign: 'center' as const, flexShrink: 0, fontWeight: icon === 'J' ? 800 : undefined }}>{icon}</span>{label}{badge}
    </a>
  )
}

export default function AdminDashboard() {
  const router = useRouter()
  const isMobile = useIsMobile()
  const [sidebarOpen, setSidebarOpen] = useState(false)

  const [bookings,  setBookings]  = useState<Booking[]>([])
  // The live `sets` table (2026-10-09). Rates, names and calendar columns come
  // from here once it loads; the DEFAULT_* constants are only the first paint.
  const [liveSets, setLiveSets] = useState<StudioSet[] | null>(null)
  useEffect(() => {
    fetch('/api/admin/sets', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (Array.isArray(d?.sets)) setLiveSets(d.sets) })
      .catch(() => {})
  }, [])
  const SETS = useMemo(() => {
    if (!liveSets) return DEFAULT_SETS
    const rows = liveSets.filter(s => s.is_active && s.slug).map(s => ({ id: s.slug as string, name: s.name }))
    return [...rows, { id: 'studio', name: 'Full Studio Takeover' }]
  }, [liveSets])
  const SET_RATES = useMemo(() => {
    const m: Record<string, number> = { ...DEFAULT_SET_RATES }
    for (const s of liveSets ?? []) if (Number(s.rate_per_hour) > 0) m[s.name] = Number(s.rate_per_hour)
    return m
  }, [liveSets])
  // Calendar columns: every active set, plus any inactive one that still has a
  // booking on the books (an archived Set Drop's history must stay visible).
  const CAL_SETS = useMemo(() => {
    if (!liveSets) return DEFAULT_CAL_SETS
    const names = liveSets.filter(s => s.is_active).map(s => s.name)
    for (const b of bookings) {
      const n = b.sets?.name
      if (n && !names.includes(n)) names.push(n)
    }
    return names
  }, [liveSets, bookings])
  const [tours,     setTours]     = useState<TourRequest[]>([])
  const [loading,   setLoading]   = useState(true)
  // Square-sourced collected revenue, keyed "YYYY-MM" → { gross, net, count }. Null until loaded.
  const [revenue,   setRevenue]   = useState<Record<string, { gross: number; net: number; count: number }> | null>(null)
  // Guest overage charging (per-row)
  const [guestPenalty,  setGuestPenalty]  = useState(50)
  const [perPersonFee,  setPerPersonFee]  = useState(10)
  // 'fee' = the legitimate $/person/HOUR charge checkout would have billed.
  // 'penalty' = the flat punitive rate for undeclared guests. See the
  // charge-overage route for why conflating them punished honest customers.
  const [overageMode,   setOverageMode]   = useState<'fee' | 'penalty'>('fee')
  const [overageHours,  setOverageHours]  = useState(1)
  const [overageFor,    setOverageFor]    = useState<string | null>(null)
  const [overageCount,  setOverageCount]  = useState(1)
  const [overageBusy,   setOverageBusy]   = useState(false)
  const [overageMsg,    setOverageMsg]    = useState<string | null>(null)
  // Cleaning fee (per-row, discretionary). Defaults configurable, loaded with the booking list.
  const [cleanFeeSet,    setCleanFeeSet]    = useState(100)
  const [cleanFeeStudio, setCleanFeeStudio] = useState(150)
  const [cleanFor,       setCleanFor]       = useState<string | null>(null)
  const [cleanAmount,    setCleanAmount]    = useState('')
  const [cleanBusy,      setCleanBusy]      = useState(false)
  const [cleanMsg,       setCleanMsg]       = useState<string | null>(null)
  const [tab,       setTab]       = useState<'upcoming' | 'past' | 'all'>('upcoming')
  const [expanded,  setExpanded]  = useState<string | null>(null)
  const [cancelling,setCancelling]= useState<string | null>(null)
  const [resending, setResending] = useState<string | null>(null)
  // ⚠️ Carries the booking id it belongs to. Without it, opening a DIFFERENT
  // booking still shows the last "Sent to …" line, which reads as confirmation
  // that an email went to a customer nobody emailed.
  const [resendMsg, setResendMsg] = useState<{ id: string; ok: boolean; text: string } | null>(null)
  const [cancellingLink, setCancellingLink] = useState<string | null>(null)
  const [noShowBusy, setNoShowBusy] = useState<string | null>(null)
  const [showManual,setShowManual]= useState(false)

  // View / calendar
  const [view,          setView]          = useState<'list' | 'calendar' | 'emails' | 'profile' | 'customers' | 'sets' | 'usage' | 'legal' | 'revenue'>('list')
  const [usage,         setUsage]         = useState<any | null>(null)
  const [usageLoading,  setUsageLoading]  = useState(false)

  // Legal / rental agreements editor
  const [legalSet,      setLegalSet]      = useState('')
  const [legalStudio,   setLegalStudio]   = useState('')
  const [legalLoading,  setLegalLoading]  = useState(false)
  const [legalSaving,   setLegalSaving]   = useState<'set' | 'studio' | null>(null)
  const [legalSaved,    setLegalSaved]    = useState<'set' | 'studio' | null>(null)
  useEffect(() => {
    if (view !== 'legal') return
    setLegalLoading(true)
    Promise.all([
      fetch(`/api/admin/settings?key=${AGREEMENT_KEYS.set}`).then(r => r.json()).catch(() => null),
      fetch(`/api/admin/settings?key=${AGREEMENT_KEYS.studio}`).then(r => r.json()).catch(() => null),
    ]).then(([s, w]) => {
      setLegalSet(s?.value ?? DEFAULT_SET_AGREEMENT)
      setLegalStudio(w?.value ?? DEFAULT_STUDIO_AGREEMENT)
      setLegalLoading(false)
    })
  }, [view])
  const saveLegal = async (which: 'set' | 'studio') => {
    setLegalSaving(which); setLegalSaved(null)
    const key = which === 'set' ? AGREEMENT_KEYS.set : AGREEMENT_KEYS.studio
    const value = which === 'set' ? legalSet : legalStudio
    const res = await fetch('/api/admin/settings', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, value }),
    })
    setLegalSaving(null)
    if (res.ok) { setLegalSaved(which); setTimeout(() => setLegalSaved(null), 2500) }
  }
  const [calDate,       setCalDate]       = useState(todayStr)
  // Closures / blocked time (migration 143) — drawn on every calendar view.
  const [closures,      setClosures]      = useState<Occurrence[]>([])
  const [closureSets,   setClosureSets]   = useState<SetOpt[]>([])
  const [closuresErr,   setClosuresErr]   = useState('')
  const [blockPrefill,  setBlockPrefill]  = useState<BlockPrefill | null>(null)
  const [openClosure,   setOpenClosure]   = useState<Occurrence | null>(null)
  // Month view fits the window: MEASURE the space below the grid's top instead
  // of guessing with vh. body is zoomed 1.25x on desktop, and Chrome reports
  // rects either zoomed or not depending on version — so detect which.
  const monthGridRef = useRef<HTMLDivElement | null>(null)
  const [monthAvail, setMonthAvail] = useState<number | null>(null)
  const [calMode,       setCalMode]       = useState<'day' | 'week' | 'month' | 'agenda'>('day')
  const [detailBooking, setDetailBooking] = useState<Booking | null>(null)
  // "Log this as an incident?" after a cleaning fee / overtime charge (migration 109).
  const [incidentPrompt, setIncidentPrompt] = useState<{ bookingId: string; category: string; feeCents?: number; name?: string | null } | null>(null)
  const [detailTour,    setDetailTour]    = useState<TourRequest | null>(null)
  const [tourBusy,      setTourBusy]      = useState(false)
  const [tourMsg,       setTourMsg]       = useState<string | null>(null)
  // Two-step decline instead of a native confirm() — a browser dialog here would
  // block the page (and freezes automated clicking).
  const [tourConfirmDecline, setTourConfirmDecline] = useState(false)
  const [addSetFor,     setAddSetFor]     = useState<Booking | null>(null)  // "add another set" modal
  const [addChargeFor,  setAddChargeFor]  = useState<Booking | null>(null)  // "add charge" (equipment/fees) modal
  const [overtimeFor,   setOvertimeFor]   = useState<Booking | null>(null)  // "charge overtime" modal
  const [guestsFor,     setGuestsFor]     = useState<Booking | null>(null)  // "party size" modal — changes guest_count and moves the fee difference
  const [textConfirmMsg, setTextConfirmMsg] = useState<string | null>(null) // extension text result
  const [nowHour,       setNowHour]       = useState(getNowHour)

  // Customer search
  const [searchQuery,    setSearchQuery]    = useState('')
  const [searchResults,  setSearchResults]  = useState<CustomerResult[]>([])
  const [searching,      setSearching]      = useState(false)
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerResult | null>(null)
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [cards,       setCards]       = useState<SquareCard[]>([])
  const [loadingCards,setLoadingCards]= useState(false)
  const [selectedCard,setSelectedCard]= useState<SquareCard | null>(null)
  const [chargeMode,  setChargeMode]  = useState<'card-on-file' | 'log-only' | 'link'>('log-only')
  // Manual booking overlap override (2026-10-07) — see lib/admin-manual-check.
  const [manualShareFloor, setManualShareFloor] = useState(false)
  const [manualOverridable, setManualOverridable] = useState(false)
  const [manualLinkUrl, setManualLinkUrl] = useState<string | null>(null)

  // Edit booking modal
  const [editBooking, setEditBooking] = useState<Booking | null>(null)
  // 2026-10-07: "Share the floor" — lets a buyout be saved over bookings the
  // buyout client agreed to share with. Only offered after the server refuses
  // with overridable:true; sends force:true, which waives ONLY the buyout check.
  const [editShareFloor, setEditShareFloor] = useState(false)
  const [editOverridable, setEditOverridable] = useState(false)
  const [editState,   setEditState]   = useState({ setName: '', date: '', startHour: 9, endHour: 11, notes: '', sendSms: true })
  const [editAnyTime, setEditAnyTime] = useState(false)
  // What this booking's CURRENT window is worth in set time alone — the baseline
  // editDiff subtracts. Snapshotted on open so add-ons/fees can never leak in.
  const [editOrigTotal, setEditOrigTotal] = useState(0)
  const [editDoorCode, setEditDoorCode] = useState<{ front: string | null; back: string | null } | null>(null)
  const [doorSending, setDoorSending]   = useState(false)
  const [doorSendMsg, setDoorSendMsg]   = useState<{ ok: boolean; text: string } | null>(null)
  // Booking Detail → DOOR CODE (2026-10-24): fetched only on SHOW, per booking.
  const [detailCode, setDetailCode] = useState<{ id: string; front: string | null; back: string | null } | null>(null)
  const [detailCodeBusy, setDetailCodeBusy] = useState(false)
  const [detailCodeErr, setDetailCodeErr] = useState('')
  useEffect(() => { setDetailCode(null); setDetailCodeErr('') }, [detailBooking?.id])
  const showDetailCode = async (id: string) => {
    setDetailCodeBusy(true); setDetailCodeErr(''); setDoorSendMsg(null)
    try {
      const r = await fetch(`/api/admin/bookings/${id}/door-code`, { cache: 'no-store' })
      const d = await r.json().catch(() => ({} as any))
      if (!r.ok) setDetailCodeErr(d.error || 'Could not load the door code.')
      else setDetailCode({ id, front: d.front ?? null, back: d.back ?? null })
    } catch { setDetailCodeErr('Could not reach the server.') }
    setDetailCodeBusy(false)
  }
  const [editCards,   setEditCards]   = useState<SquareCard[]>([])
  const [editCard,    setEditCard]    = useState<SquareCard | null>(null)
  const [editSquareCustId, setEditSquareCustId] = useState<string | null>(null)
  const [editAction,        setEditAction]        = useState<'save' | 'link' | 'charge' | 'text' | null>(null)
  const [editPayLink,       setEditPayLink]       = useState<string | null>(null)
  const [editError,         setEditError]         = useState('')
  const [editCopied,        setEditCopied]        = useState(false)
  const [editSmsStatus,     setEditSmsStatus]     = useState<'sent' | string | null>(null)
  const [editChargeSuccess, setEditChargeSuccess] = useState(false)
  // Manual keyed-in card charge (no saved card required). When set, the
  // AdminCardCharge modal opens for this amount/booking.
  const [chargeCardFor, setChargeCardFor] = useState<null | {
    amount: number
    title?: string
    description?: string
    bookingId?: string
    newTotal?: number
    customerId?: string | null
    email?: string | null
    phone?: string | null
    name?: string | null
    // 2026-12-13: set when EDIT BOOKING already saved new times before this
    // card window opened. Closing it without paying puts the booking back.
    revertTo?: EditSnapshot
  }>(null)

  const [manual, setManual] = useState({
    setSlug: 'set-a', date: tomorrow(), startHour: 10, endHour: 12,
    name: '', email: '', phone: '', notes: '', totalAmount: 0, sendSms: true,
  })
  const [manualAnyTime, setManualAnyTime] = useState(false)
  // 2026-10-07: TOTAL AMOUNT fills itself (hours × the set's rate, or the
  // buyout rate) until you type over it. Kept as a string so the field can be
  // cleared — a number input bound to 0 would never let the 0 go.
  const [manualTotalTyped, setManualTotalTyped] = useState<string | null>(null)
  // 2026-10-14: guest vs member for the manual-booking price. null = unknown
  // (no email yet, or the lookup failed) -> plain set rate, as before.
  const [manualMember, setManualMember] = useState<{ isMember: boolean | null; surcharge: number }>({ isMember: null, surcharge: 10 })
  const [submitting,   setSubmitting]   = useState(false)
  const [submitError,  setSubmitError]  = useState('')
  const [submitSuccess,setSubmitSuccess]= useState(false)

  // Profile
  const [profileMagicSent,  setProfileMagicSent]  = useState(false)
  const [profileMagicLoading, setProfileMagicLoading] = useState(false)
  const [profilePwOld,      setProfilePwOld]      = useState('')
  const [profilePwNew,      setProfilePwNew]      = useState('')
  const [profilePwConfirm,  setProfilePwConfirm]  = useState('')
  const [profilePwMsg,      setProfilePwMsg]      = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const [profilePwLoading,  setProfilePwLoading]  = useState(false)
  const [profileShowOld,    setProfileShowOld]    = useState(false)
  const [profileShowNew,    setProfileShowNew]    = useState(false)

  // Customers view
  const [custList,         setCustList]         = useState<CustomerListItem[]>([])
  const [custTotal,        setCustTotal]        = useState(0)
  const [custPage,         setCustPage]         = useState(1)
  const [custSearch,       setCustSearch]       = useState('')
  const [custFilter,       setCustFilter]       = useState('all')
  const [custLoading,      setCustLoading]      = useState(false)
  const [custDetail,       setCustDetail]       = useState<CustomerDetailData | null>(null)
  const [custDetailLoading,setCustDetailLoading]= useState(false)
  const [custEditMode,     setCustEditMode]     = useState(false)
  const [custEditDraft,    setCustEditDraft]    = useState({ name: '', email: '', phone: '' })
  const [custEditSaving,   setCustEditSaving]   = useState(false)
  const [custNoteText,     setCustNoteText]     = useState('')
  const [custNoteTag,      setCustNoteTag]      = useState('general')
  const [custNoteAdding,   setCustNoteAdding]   = useState(false)
  const [custPricingDraft,  setCustPricingDraft]  = useState<{ hourly_rate: string; equipment_discount_percent: string; sets: Record<string, string>; comp_no_card: boolean; short_notice: boolean; short_notice_until: string; short_notice_view: boolean }>({ hourly_rate: '', equipment_discount_percent: '', sets: {}, comp_no_card: false, short_notice: false, short_notice_until: '', short_notice_view: false })
  const [custPricingSaving, setCustPricingSaving] = useState(false)
  const [plusBusy, setPlusBusy] = useState(false)
  // 2026-10-14: SELL Plus on a card on file (customer standing in the studio).
  const [sellPlus, setSellPlus] = useState<null | { loading: boolean; cards: any[]; cardId: string; cents: number | null; isIntro: boolean; autoRenew: boolean; msg: string; ok: boolean }>(null)
  const [dupGroups,         setDupGroups]         = useState<any[]>([])
  const [dupLoading,        setDupLoading]         = useState(false)
  const [dupPanelOpen,      setDupPanelOpen]       = useState(false)
  const [dupPrimaryMap,     setDupPrimaryMap]       = useState<Record<number, string>>({})  // groupIdx → primaryId
  const [dupMerging,        setDupMerging]          = useState<number | null>(null)
  const [dupMergingAll,     setDupMergingAll]        = useState(false)
  const [dupMergeResult,    setDupMergeResult]      = useState<Record<number, string>>({})
  const custSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [bookingsOpen,     setBookingsOpen]     = useState(true)
  const [settingsOpen,     setSettingsOpen]     = useState(false)

  const [emailSettings,    setEmailSettings]    = useState<EmailSetting[]>([])
  const [emailLoading,     setEmailLoading]     = useState(false)
  const [emailSaving,      setEmailSaving]       = useState<string | null>(null)
  const [emailEditKey,     setEmailEditKey]      = useState<string | null>(null)
  const [emailDraft,       setEmailDraft]        = useState<Partial<EmailSetting>>({})
  const [emailSaveMsg,     setEmailSaveMsg]      = useState<string | null>(null)
  const [emailPreviewKey,  setEmailPreviewKey]   = useState<string | null>(null)
  const [banMessage,       setBanMessage]        = useState('We were unable to process your booking. Please contact the studio directly at (832) 408-1631.')
  const [banMessageSaving, setBanMessageSaving]  = useState(false)
  const [banMessageSaved,  setBanMessageSaved]   = useState(false)
  const [buyoutRate,       setBuyoutRate]        = useState('400')
  const [buyoutSaving,     setBuyoutSaving]      = useState(false)
  const [buyoutSaved,      setBuyoutSaved]       = useState(false)
  const [cleanDefSaving,   setCleanDefSaving]    = useState(false)
  const [cleanDefSaved,    setCleanDefSaved]     = useState(false)
  const [gcalSyncOn,       setGcalSyncOn]        = useState(true)
  const [gcalSyncSaving,   setGcalSyncSaving]    = useState(false)

  // ── Sets Manager ───────────────────────────────────────────────────────────
  const [setsList,     setSetsList]     = useState<StudioSet[]>([])
  const [setsLoading,  setSetsLoading]  = useState(false)
  const [setsError,    setSetsError]    = useState('')
  const [setEditId,    setSetEditId]    = useState<string | null>(null)   // set id, or 'new', or null
  const [setDraft,     setSetDraft]     = useState<SetDraft>(EMPTY_SET_DRAFT)
  const [setsSaving,   setSetsSaving]   = useState(false)
  const [setsBusyId,   setSetsBusyId]   = useState<string | null>(null)   // toggling/deleting row

  // ── Short-notice booking requests ─────────────────────────────────────────
  const [shortReqs,    setShortReqs]    = useState<any[]>([])
  const [shortReqUntil, setShortReqUntil] = useState<Record<string, string>>({})
  const [shortReqBusy, setShortReqBusy] = useState<string | null>(null)
  // ⚠️ The outcome of resolving a request used to be DISCARDED — a declined card,
  // a slot taken since the ask, or a price that moved all looked identical to
  // success: the row just vanished. Approval moves real money now, so it has to
  // say what happened.
  const [shortReqNote, setShortReqNote] = useState<string | null>(null)
  // Resolved requests. The banner only ever showed PENDING, so answering one
  // made it vanish with no record of what was decided.
  const [shortHist, setShortHist] = useState<any[] | null>(null)
  const [showHist, setShowHist] = useState(false)
  const fetchShortReqs = useCallback(async () => {
    const res = await fetch('/api/admin/short-notice-requests', { cache: 'no-store' })
    const d = await res.json().catch(() => ({}))
    setShortReqs(d.requests ?? [])
  }, [])
  useEffect(() => { fetchShortReqs() }, [fetchShortReqs])
  const fetchShortHist = useCallback(async () => {
    const res = await fetch('/api/admin/short-notice-requests?history=1', { cache: 'no-store' })
    const d = await res.json().catch(() => ({}))
    setShortHist(d.history ?? [])
  }, [])
  const resolveShortReq = async (token: string, action: string, until?: string, reason?: string) => {
    setShortReqBusy(token); setShortReqNote(null)
    try {
      const res = await fetch(`/api/short-notice/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, until, reason }) })
      const d = await res.json().catch(() => ({} as any))
      if (!res.ok) {
        setShortReqNote(`⚠️ ${d.error || 'Something went wrong — nothing was charged.'}`)
      } else if (d.outcome === 'charged') {
        setShortReqNote(`✅ Charged $${d.amount} — booked, confirmed, door code sent.`)
      } else if (d.outcome === 'held') {
        setShortReqNote(`⏳ ${d.noCard ? 'No card on file' : "Card didn't go through"}. Slot held ${d.minsHeld} min and a payment link was sent — no door code until they pay.`)
      } else if (d.status === 'denied') {
        setShortReqNote('Request denied.')
      } else {
        setShortReqNote('Approved to book themselves — nothing charged.')
      }
    } catch {
      setShortReqNote('⚠️ Something went wrong — check the booking before retrying.')
    }
    await fetchShortReqs()
    setShortReqBusy(null)
  }

  // ── Reschedule requests (Plus members asking for short-notice hours) ──────
  // ⚠️ SECOND approval surface — the first is /reschedule/approve/[token] (the
  // link in the owner's text). Both POST the same /api/reschedule-request/[token],
  // so the behaviour cannot drift. See admin-two-sidebars.
  const [rrReqs, setRrReqs] = useState<any[]>([])
  const [rrBusy, setRrBusy] = useState<string | null>(null)
  const [rrNote, setRrNote] = useState<string | null>(null)
  const fetchRrReqs = useCallback(async () => {
    const res = await fetch('/api/admin/reschedule-requests', { cache: 'no-store' })
    const d = await res.json().catch(() => ({}))
    setRrReqs(d.requests ?? [])
  }, [])
  useEffect(() => { fetchRrReqs() }, [fetchRrReqs])
  const resolveRr = async (token: string, action: 'approve' | 'decline', reason?: string) => {
    setRrBusy(token); setRrNote(null)
    try {
      const res = await fetch(`/api/reschedule-request/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, reason }) })
      const d = await res.json().catch(() => ({} as any))
      if (!res.ok) setRrNote(`⚠️ ${d.error || 'Something went wrong — nothing was moved.'}`)
      else if (action === 'approve') setRrNote(`✅ Moved to ${d.when} — new door code texted to the member.`)
      else setRrNote('Declined — the member was texted and keeps their original time.')
    } catch {
      setRrNote('⚠️ Something went wrong — check the booking before retrying.')
    }
    await fetchRrReqs()
    setRrBusy(null)
  }

  // ── Customer fetch helpers ───────────────────────────────────────────────
  const fetchCustomers = useCallback(async (search: string, filter: string, page: number) => {
    setCustLoading(true)
    const params = new URLSearchParams({ page: String(page), limit: '50' })
    if (search.trim().length >= 2) params.set('q', search.trim())
    if (filter !== 'all') params.set('status', filter)
    const res = await fetch(`/api/admin/customers?${params}`, { headers: { 'x-admin-password': document.cookie.match(/admin_token=([^;]+)/)?.[1] ?? '' } })
    const data = await res.json()
    setCustList(data.customers ?? [])
    setCustTotal(data.total ?? 0)
    setCustLoading(false)
  }, [])

  useEffect(() => {
    if (view === 'customers') fetchCustomers(custSearch, custFilter, custPage)
  }, [view, custPage, custFilter]) // eslint-disable-line

  // Deep-link support: /admin/dashboard?view=customers lands on that view (used by
  // the shared admin sidebar when navigating in from a standalone page).
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get('view')
    const allowed = ['list', 'calendar', 'emails', 'profile', 'customers', 'sets', 'usage', 'legal', 'revenue']
    if (v && allowed.includes(v)) setView(v as any)
    const cal = new URLSearchParams(window.location.search).get('cal')
    if (cal && ['day', 'week', 'month', 'agenda'].includes(cal)) setCalMode(cal as any)
  }, [])

  // Pull true collected revenue from Square (net of refunds) for the stat cards
  // and the Revenue view. Cached server-side, so this is cheap.
  useEffect(() => {
    fetch('/api/admin/revenue', { cache: 'no-store' })
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d?.months) setRevenue(d.months) })
      .catch(() => {})
  }, [])

  const fetchCustomerDetail = useCallback(async (id: string) => {
    setCustDetailLoading(true)
    const res = await fetch(`/api/admin/customers/${id}`)
    const data = await res.json()
    const cust = data.customer ?? null
    setCustDetail(cust)
    if (cust?.pricingOverrides) {
      const po = cust.pricingOverrides
      setCustPricingDraft({
        hourly_rate: po.hourly_rate != null ? String(po.hourly_rate) : '',
        equipment_discount_percent: po.equipment_discount_percent != null ? String(po.equipment_discount_percent) : '',
        sets: Object.fromEntries(
          Object.entries(po.sets ?? {}).map(([k, v]) => [k, v != null ? String(v) : ''])
        ),
        comp_no_card: !!po.comp_no_card,
        short_notice: !!po.short_notice,
        short_notice_until: po.short_notice_until ?? '',
        short_notice_view: !!po.short_notice_view,
      })
    } else {
      setCustPricingDraft({ hourly_rate: '', equipment_discount_percent: '', sets: {}, comp_no_card: false, short_notice: false, short_notice_until: '', short_notice_view: false })
    }
    setCustDetailLoading(false)
  }, [])

  // Deep-link from Recent Signups: /admin/dashboard?view=customers&openEmail=<email>
  // lands on the customers view and opens that person's detail (resolved by email).
  useEffect(() => {
    const email = new URLSearchParams(window.location.search).get('openEmail')
    if (!email) return
    setView('customers')
    setCustSearch(email)
    ;(async () => {
      const token = document.cookie.match(/admin_token=([^;]+)/)?.[1] ?? ''
      const res = await fetch(`/api/admin/customers?q=${encodeURIComponent(email)}&limit=50`, { headers: { 'x-admin-password': token } })
      const data = await res.json().catch(() => ({}))
      const list = data.customers ?? []
      const match = list.find((c: any) => (c.email || '').toLowerCase() === email.toLowerCase()) || list[0]
      if (match) fetchCustomerDetail(match.id)
    })()
  }, [fetchCustomerDetail])

  // Never carry a half-open sale from one customer to the next.
  useEffect(() => { setSellPlus(null) }, [custDetail?.id])
  // From a booking: jump to that customer and open the sale straight away.
  const [pendingSellFor, setPendingSellFor] = useState<string | null>(null)
  useEffect(() => {
    if (pendingSellFor && custDetail?.id === pendingSellFor) { setPendingSellFor(null); openSellPlus() }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [custDetail?.id, pendingSellFor])
  const openSellPlus = async () => {
    if (!custDetail) return
    setSellPlus({ loading: true, cards: [], cardId: '', cents: null, isIntro: false, autoRenew: false, msg: '', ok: false })
    const [cr, qr] = await Promise.all([
      fetch(`/api/admin/booking-cards?email=${encodeURIComponent(custDetail.email || '')}`).then(r => r.json()).catch(() => ({})),
      fetch(`/api/admin/customers/${custDetail.id}/plus`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'quote' }) }).then(r => r.json()).catch(() => ({})),
    ])
    const cards = (cr.cards ?? []).filter((c: any) => c.prepaidType !== 'PREPAID')
    setSellPlus({ loading: false, cards, cardId: cards[0]?.id ?? '', cents: qr.cents ?? null, isIntro: !!qr.isIntro, autoRenew: false,
      msg: qr.error ? qr.error : !cards.length ? 'No card on file for this email. Have them buy Plus on madekulture.com/plus.' : '', ok: false })
  }
  const confirmSellPlus = async () => {
    if (!custDetail || !sellPlus) return
    const card = sellPlus.cards.find(c => c.id === sellPlus.cardId)
    if (!card || sellPlus.cents == null) return
    setSellPlus(p => p && ({ ...p, loading: true, msg: '' }))
    const r = await fetch(`/api/admin/customers/${custDetail.id}/plus`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'sell', squareCardId: card.id, squareCustomerId: card.squareCustomerId, expectedCents: sellPlus.cents, autoRenew: sellPlus.autoRenew }) })
    const d = await r.json().catch(() => ({}))
    if (r.status === 409 && d.code === 'price_changed') { setSellPlus(p => p && ({ ...p, loading: false, cents: d.cents, isIntro: false, msg: d.error })); return }
    if (!r.ok) { setSellPlus(p => p && ({ ...p, loading: false, msg: d.error || 'Failed.' })); return }
    setSellPlus(p => p && ({ ...p, loading: false, ok: true, msg: `Charged $${(d.cents / 100).toFixed(0)}. Plus is active for 1 year. Receipt emailed.` }))
    await fetchCustomerDetail(custDetail.id)
  }

  // Grant (comp) / revoke / toggle-auto-renew a customer's Plus membership.
  const plusAction = async (action: string, extra: Record<string, any> = {}) => {
    if (!custDetail) return
    setPlusBusy(true)
    try {
      await fetch(`/api/admin/customers/${custDetail.id}/plus`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      })
      await fetchCustomerDetail(custDetail.id)
    } finally { setPlusBusy(false) }
  }

  const fetchEmailSettings = useCallback(async () => {
    setEmailLoading(true)
    const res  = await fetch('/api/admin/email-settings')
    const data = await res.json()
    setEmailSettings(data.settings || [])
    setEmailLoading(false)
  }, [])

  useEffect(() => {
    if (view === 'emails') {
      fetchEmailSettings()
      fetch('/api/admin/settings?key=ban_message')
        .then(r => r.ok ? r.json() : null)
        .then(d => { if (d?.value) setBanMessage(d.value) })
        .catch(() => {})
    }
  }, [view, fetchEmailSettings])

  async function saveEmailSetting(key: string, patch: Partial<EmailSetting>) {
    setEmailSaving(key)
    await fetch('/api/admin/email-settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, ...patch }),
    })
    await fetchEmailSettings()
    setEmailSaving(null)
    setEmailSaveMsg('Saved')
    setTimeout(() => setEmailSaveMsg(null), 2000)
  }

  // Update current time line every minute
  useEffect(() => {
    const id = setInterval(() => setNowHour(getNowHour()), 60_000)
    return () => clearInterval(id)
  }, [])

  const fetchBookings = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    const res = await fetch('/api/admin/bookings', { cache: 'no-store' })
    if (res.status === 401) { router.push('/admin'); return }
    const data = await res.json()
    const visits = data.visits || {}
    if (data.regularThreshold) REGULAR_AT = Number(data.regularThreshold)
    const standing = data.standing || {}
    const plusMap = data.plus || {}
    setBookings((data.bookings || []).map((b: Booking) => ({ ...b, visit: visits[b.id] ?? null, standing: (b.customer_id && standing[b.customer_id]) || null, plus: (b.customer_id && plusMap[b.customer_id]) || null })))
    if (data.guestPenaltyPerHead) setGuestPenalty(Number(data.guestPenaltyPerHead))
    if (data.perPersonFee)        setPerPersonFee(Number(data.perPersonFee))
    if (data.cleaningFeeSet)      setCleanFeeSet(Number(data.cleaningFeeSet))
    if (data.cleaningFeeStudio)   setCleanFeeStudio(Number(data.cleaningFeeStudio))
    setLoading(false)
  }, [router])

  // Tours load separately on purpose: a tours failure must never blank the
  // booking list, which is the thing the calendar exists for.
  const fetchTours = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/tours', { cache: 'no-store' })
      if (!res.ok) return
      const data = await res.json()
      setTours(data.tours || [])
    } catch { /* non-fatal */ }
  }, [])

  // Approve / decline from the calendar. Posts to the SAME token route the text
  // link uses, so there is one decision path — this cannot drift from the SMS one.
  const decideTour = async (t: TourRequest, action: 'approve' | 'decline') => {
    if (tourBusy) return
    setTourBusy(true); setTourMsg(null)
    try {
      const res  = await fetch(`/api/tours/decide/${t.decision_token}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      })
      const data = await res.json()
      if (!res.ok) { setTourMsg(data.error || 'Failed — nothing changed.'); setTourBusy(false); return }
      const next = data.status || (action === 'approve' ? 'approved' : 'declined')
      setTours(prev => prev.map(x => (x.id === t.id ? { ...x, status: next } : x)))
      setDetailTour(prev => (prev && prev.id === t.id ? { ...prev, status: next } : prev))
      setTourMsg(action === 'approve'
        ? 'Approved — they have been texted and it is on the Google Calendar.'
        : 'Declined — they have been texted.')
      setTourBusy(false)
      setTourConfirmDecline(false)
      fetchTours()
    } catch {
      setTourMsg('Failed — nothing changed.'); setTourBusy(false)
    }
  }

  const openTour = (t: TourRequest) => {
    setDetailBooking(null)
    setTourMsg(null); setTourConfirmDecline(false)
    setDetailTour(t)
  }

  // Charge a guest overage to the card on file (penalty × extra guests).
  // What the chosen mode works out to. 'fee' bills per person PER HOUR, which is
  // how a group that grew for part of the session should be charged; 'penalty' is
  // flat per head and ignores hours entirely.
  const overageAmount = (mode: 'fee' | 'penalty', heads: number, hrs: number) =>
    mode === 'fee' ? heads * perPersonFee * hrs : heads * guestPenalty

  const chargeOverage = async (b: Booking) => {
    if (overageBusy) return
    const amt = overageAmount(overageMode, overageCount, overageHours)
    if (!(amt > 0)) { setOverageMsg('That works out to $0'); return }
    const what = overageMode === 'fee'
      ? `${overageCount} extra guest(s) for ${overageHours}hr at $${perPersonFee}/person/hr`
      : `${overageCount} undeclared guest(s) at the flat $${guestPenalty} penalty — this also FLAGS the customer`
    if (!confirm(`Charge ${b.customers?.name || 'this customer'} $${amt.toFixed(2)}?\n\n${what}`)) return
    setOverageBusy(true); setOverageMsg(null)
    try {
      const res = await fetch(`/api/admin/bookings/${b.id}/charge-overage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ extraGuests: overageCount, hours: overageHours, mode: overageMode, sendSms: true }),
      })
      const data = await res.json()
      if (!res.ok) { setOverageMsg(data.error || 'Charge failed'); setOverageBusy(false); return }
      if (data.totalWarning) { setOverageMsg(data.totalWarning); setOverageBusy(false); return }
      setOverageMsg(`Charged $${Number(data.amount).toFixed(2)} · note logged`)
      setOverageBusy(false)
      setTimeout(() => { setOverageFor(null); setOverageMsg(null); setOverageCount(1) }, 2500)
    } catch {
      setOverageMsg('Charge failed'); setOverageBusy(false)
    }
  }

  // Charge a discretionary cleaning fee to the card on file.
  const chargeCleaning = async (b: Booking) => {
    if (cleanBusy) return
    const amt = Number(cleanAmount)
    if (!(amt > 0)) { setCleanMsg('Enter an amount'); return }
    if (!confirm(`Charge ${b.customers?.name || 'this customer'} a $${amt.toFixed(2)} cleaning fee to the card on file?`)) return
    setCleanBusy(true); setCleanMsg(null)
    try {
      const res = await fetch(`/api/admin/bookings/${b.id}/cleaning-fee`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: amt, sendSms: true }),
      })
      const data = await res.json()
      if (!res.ok) { setCleanMsg(data.error || 'Charge failed'); setCleanBusy(false); return }
      setCleanMsg(`Charged $${Number(data.amount).toFixed(2)}`)
      setCleanBusy(false)
      fetchBookings(true)
      setIncidentPrompt({ bookingId: b.id, category: 'messy', feeCents: Math.round(Number(data.amount) * 100), name: b.customers?.name })
      setTimeout(() => { setCleanFor(null); setCleanMsg(null); setCleanAmount('') }, 2200)
    } catch {
      setCleanMsg('Charge failed'); setCleanBusy(false)
    }
  }

  // Mark a booking's cleaning as reviewed with no charge.
  const markClean = async (b: Booking) => {
    await fetch(`/api/admin/bookings/${b.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cleaning_status: 'waived' }),
    }).catch(() => {})
    fetchBookings(true)
  }

  // Manual check-in / check-out override (no-show, forgotten check-out, etc.)
  const setCheckStatus = async (b: Booking, patch: { checked_in_at?: string | null; checked_out_at?: string | null }) => {
    await fetch(`/api/admin/bookings/${b.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }).catch(() => {})
    fetchBookings(true)
  }

  useEffect(() => { fetchBookings() }, [fetchBookings])
  useEffect(() => { fetchTours() }, [fetchTours])

  // Closures load separately, like tours: a failure must never blank the
  // bookings — but it is SHOWN, never rendered as "nothing blocked".
  const calMonth = calDate.slice(0, 7)
  const fetchClosures = useCallback(async () => {
    try {
      const anchor = `${calMonth}-01`
      const res = await fetch(`/api/admin/closures?from=${addDays(anchor, -45)}&to=${addDays(anchor, 420)}`, { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { setClosuresErr(data.error || 'Could not load blocked time.'); return }
      setClosuresErr(''); setClosures(data.occurrences || []); setClosureSets(data.sets || [])
    } catch { setClosuresErr('Could not load blocked time.') }
  }, [calMonth])
  useEffect(() => { fetchClosures() }, [fetchClosures])

  useEffect(() => {
    if (calMode !== 'month' || isMobile) return
    const measure = () => {
      const el = monthGridRef.current
      if (!el) return
      const Z = parseFloat((getComputedStyle(document.body) as any).zoom) || 1
      // Probe: how tall does a 100px CSS box REPORT? ≈100·Z ⇒ rects are in screen px.
      const probe = document.createElement('div')
      probe.style.cssText = 'position:absolute;visibility:hidden;height:100px;width:1px'
      document.body.appendChild(probe)
      const r = probe.getBoundingClientRect().height / 100
      probe.remove()
      const top = el.getBoundingClientRect().top
      const avail = Math.abs(r - Z) < Math.abs(r - 1)
        ? (window.innerHeight - top) / Z      // rects in screen px
        : window.innerHeight / Z - top        // rects in CSS px
      setMonthAvail(avail - 28)               // breathing room under the last row
    }
    const raf = requestAnimationFrame(measure)
    window.addEventListener('resize', measure)
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', measure) }
  }, [calMode, isMobile, calDate])

  // Auto-refresh bookings whenever the admin returns to this tab/window, so a
  // booking made elsewhere (or by a customer) shows up without a manual reload.
  useEffect(() => {
    const refetch = () => { fetchBookings(true); fetchTours(); fetchClosures() }
    const onVis   = () => { if (!document.hidden) { fetchBookings(true); fetchTours(); fetchClosures() } }
    window.addEventListener('focus', refetch)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.removeEventListener('focus', refetch)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [fetchBookings, fetchTours, fetchClosures])

  // ── Sets Manager helpers ─────────────────────────────────────────────────────
  const fetchSets = useCallback(async () => {
    setSetsLoading(true); setSetsError('')
    try {
      const res  = await fetch('/api/admin/sets')
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to load sets')
      setSetsList(data.sets ?? [])
    } catch (e: any) {
      setSetsError(e.message || 'Failed to load sets')
    }
    setSetsLoading(false)
  }, [])

  useEffect(() => {
    if (view === 'sets') {
      fetchSets()
      fetch('/api/admin/settings?key=buyout_rate')
        .then(r => r.ok ? r.json() : null)
        .then(d => { if (d?.value) setBuyoutRate(String(d.value)) })
        .catch(() => {})
      fetch('/api/admin/settings?key=gcal_sync_enabled')
        .then(r => r.ok ? r.json() : null)
        .then(d => { if (d?.value != null) setGcalSyncOn(d.value === 'true') })
        .catch(() => {})
    }
  }, [view, fetchSets])

  const startNewSet = () => {
    setSetEditId('new')
    setSetDraft(EMPTY_SET_DRAFT)
    setSetsError('')
  }

  const startEditSet = (s: StudioSet) => {
    setSetEditId(s.id)
    setSetsError('')
    setSetDraft({
      name:          s.name,
      slug:          s.slug ?? '',
      description:   s.description ?? '',
      rate_per_hour: String(s.rate_per_hour),
      min_hours:     s.min_hours == null ? '' : String(s.min_hours),
      capacity:      String(s.capacity),
      features:      (s.features ?? []).join(', '),
      photo_url:     s.photo_url ?? '',
      dimensions:    s.dimensions ?? '',
      sort_order:    s.sort_order == null ? '100' : String(s.sort_order),
      category:      s.category ?? 'standard',
      accent_gradient: s.accent_gradient ?? '',
      is_active:     s.is_active,
    })
  }

  const cancelEditSet = () => { setSetEditId(null); setSetDraft(EMPTY_SET_DRAFT); setSetsError('') }

  const saveSet = async () => {
    if (!setDraft.name.trim()) { setSetsError('Set name is required'); return }
    setSetsSaving(true); setSetsError('')
    try {
      const isNew = setEditId === 'new'
      const res = await fetch(isNew ? '/api/admin/sets' : `/api/admin/sets/${setEditId}`, {
        method: isNew ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name:          setDraft.name,
          slug:          setDraft.slug,
          description:   setDraft.description,
          rate_per_hour: setDraft.rate_per_hour,
          min_hours:     setDraft.min_hours === '' ? null : setDraft.min_hours,
          capacity:      setDraft.capacity,
          features:      setDraft.features,
          photo_url:     setDraft.photo_url,
          dimensions:    setDraft.dimensions,
          sort_order:    setDraft.sort_order,
          category:      setDraft.category,
          accent_gradient: setDraft.accent_gradient,
          is_active:     setDraft.is_active,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Could not save set')
      cancelEditSet()
      await fetchSets()
    } catch (e: any) {
      setSetsError(e.message || 'Could not save set')
    }
    setSetsSaving(false)
  }

  const toggleSetActive = async (s: StudioSet) => {
    setSetsBusyId(s.id); setSetsError('')
    try {
      const res = await fetch(`/api/admin/sets/${s.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: !s.is_active }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Could not update set')
      await fetchSets()
    } catch (e: any) {
      setSetsError(e.message || 'Could not update set')
    }
    setSetsBusyId(null)
  }

  const deleteSet = async (s: StudioSet) => {
    if (!confirm(`Delete "${s.name}"? This can't be undone. (If it has bookings, deactivate it instead.)`)) return
    setSetsBusyId(s.id); setSetsError('')
    try {
      const res = await fetch(`/api/admin/sets/${s.id}`, { method: 'DELETE' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Could not delete set')
      await fetchSets()
    } catch (e: any) {
      setSetsError(e.message || 'Could not delete set')
    }
    setSetsBusyId(null)
  }

  useEffect(() => {
    if (view !== 'usage') return
    setUsageLoading(true)
    fetch('/api/admin/usage')
      .then(r => r.json())
      .then(d => { setUsage(d); setUsageLoading(false) })
      .catch(() => setUsageLoading(false))
  }, [view])

  useEffect(() => {
    if (searchTimer.current) clearTimeout(searchTimer.current)
    if (searchQuery.length < 2) { setSearchResults([]); return }
    setSearching(true)
    searchTimer.current = setTimeout(async () => {
      const res  = await fetch(`/api/admin/customers?q=${encodeURIComponent(searchQuery)}`)
      const data = await res.json()
      setSearchResults(data.customers || [])
      setSearching(false)
    }, 300)
  }, [searchQuery])

  const selectCustomer = async (c: CustomerResult) => {
    setSelectedCustomer(c)
    setSearchQuery(c.name)
    setSearchResults([])
    setManual(m => ({ ...m, name: c.name, email: c.email, phone: c.phone }))
    // 2026-10-07: look cards up by EMAIL across every Square profile and past
    // booking (the same robust lookup Edit Booking uses). The old check only saw
    // a card saved on the customer record, so guests' cards never showed.
    setLoadingCards(true)
    try {
      const res  = await fetch(`/api/admin/booking-cards?email=${encodeURIComponent(c.email || '')}`)
      const data = await res.json().catch(() => ({}))
      const list: SquareCard[] = data.cards || []
      setCards(list)
      setSelectedCard(list[0] ?? null)
      setChargeMode(list.length ? 'card-on-file' : 'log-only')
    } catch {
      setCards([]); setSelectedCard(null); setChargeMode('log-only')
    }
    setLoadingCards(false)
  }

  const clearCustomer = () => {
    setSelectedCustomer(null); setSearchQuery(''); setSearchResults([])
    setCards([]); setSelectedCard(null); setChargeMode('log-only')
    setManual(m => ({ ...m, name: '', email: '', phone: '' }))
  }

  const resetModal = () => {
    clearCustomer()
    setManual({ setSlug: 'set-a', date: tomorrow(), startHour: 10, endHour: 12, name: '', email: '', phone: '', notes: '', totalAmount: 0, sendSms: true })
    setManualAnyTime(false); setManualTotalTyped(null)
    setManualShareFloor(false); setManualOverridable(false); setManualLinkUrl(null)
    setSubmitError(''); setSubmitSuccess(false)
  }

  // Manual booking price: hours × rate (buyout rate for a Full Studio Takeover).
  const manualRate = manual.setSlug === 'studio'
    ? (Number(buyoutRate) || 400)
    : effectiveRateFor(SETS.find(x => x.id === manual.setSlug)?.name || '', null, SET_RATES)
  // A guest (no website login) pays the set rate + the guest surcharge per
  // hour, exactly like website checkout. Buyouts have no surcharge.
  const manualGuestAdd = manual.setSlug !== 'studio' && manualMember.isMember === false ? manualMember.surcharge : 0
  const manualAutoTotal = Math.max(Math.round(spanHours(manual.startHour, manual.endHour) * (manualRate + manualGuestAdd) * 100) / 100, 0)
  useEffect(() => {
    const email = (manual.email || '').trim()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { setManualMember(m => ({ ...m, isMember: null })); return }
    let live = true
    const t = setTimeout(() => {
      fetch(`/api/admin/customers/member-status?email=${encodeURIComponent(email)}`, { cache: 'no-store' })
        .then(r => r.ok ? r.json() : null)
        .then(d => { if (live && d) setManualMember({ isMember: d.isMember ?? null, surcharge: Number(d.guestSurchargePerHour ?? 10) }) })
        .catch(() => { if (live) setManualMember(m => ({ ...m, isMember: null })) })
    }, 400)
    return () => { live = false; clearTimeout(t) }
  }, [manual.email])
  const manualTotal = manualTotalTyped === null ? manualAutoTotal : (Number(manualTotalTyped) || 0)
  // The buyout rate is otherwise only loaded on the Sets tab.
  useEffect(() => {
    fetch('/api/admin/settings?key=buyout_rate')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d?.value) setBuyoutRate(String(d.value)) })
      .catch(() => {})
  }, [])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault(); setSubmitting(true); setSubmitError(''); setManualLinkUrl(null)
    const charging = chargeMode === 'card-on-file' && !!selectedCard
    const linking  = chargeMode === 'link'
    if ((charging || linking) && !(manualTotal > 0)) { setSubmitError('Enter an amount above $0 to charge or send a link.'); setSubmitting(false); return }
    const endpoint = charging ? '/api/admin/charge' : '/api/admin/bookings'
    const force = manualShareFloor || undefined
    // Only the AUTO guest price is split out; a typed amount is the admin's call.
    const guestSurchargeAmount = manualTotalTyped === null && manualGuestAdd
      ? Math.round(spanHours(manual.startHour, manual.endHour) * manualGuestAdd * 100) / 100 : 0
    const body = charging
      ? { squareCardId: selectedCard!.id, squareCustomerId: selectedCard!.squareCustomerId || selectedCustomer?.squareCustomerId, ...manual, totalAmount: manualTotal, force, guestSurchargeAmount }
      // A link booking starts at $0 — the Square webhook adds the amount once they pay.
      : { ...manual, totalAmount: linking ? 0 : manualTotal, force, guestSurchargeAmount: linking ? 0 : guestSurchargeAmount }
    const res  = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) { setSubmitError(data.error || 'Failed'); setManualOverridable(!!data.overridable); setSubmitting(false); return }
    if (linking && data.bookingId) {
      const setLabel = SETS.find(x => x.id === manual.setSlug)?.name || 'Booking'
      const hrs = spanHours(manual.startHour, manual.endHour)
      const lr = await fetch(`/api/admin/bookings/${data.bookingId}/payment-link`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: manualTotal,
          description: `Made Kulture — ${setLabel} ${manual.date}`,
          phone: manual.phone, customerName: manual.name, sendSms: true,
          lines: [{ amount: manualTotal, quantity: 1, label: `${setLabel} · ${hrs} hr · ${manual.date}` }],
        }),
      })
      const ld = await lr.json().catch(() => ({}))
      setSubmitting(false); fetchBookings()
      if (!lr.ok) { setSubmitError(`Booked, but the payment link failed: ${ld.error || 'unknown error'}. Send one from the booking.`); return }
      setManualLinkUrl(ld.url || null)
      return
    }
    setSubmitSuccess(true)
    setTimeout(() => { setSubmitSuccess(false); setShowManual(false); resetModal(); fetchBookings() }, 1500)
  }

  const handleLogout = async () => {
    await fetch('/api/admin/auth', { method: 'DELETE' })
    router.push('/admin')
  }
  // 2026-11-23: cancels every admin session on the server (lost phone, shared computer).
  const handleLogoutAll = async () => {
    if (!window.confirm('Sign out of the admin on EVERY device (phone, tablet, this computer)? You will need to log in again.')) return
    const r = await fetch('/api/admin/auth?all=1', { method: 'DELETE' })
    if (!r.ok) { const d = await r.json().catch(() => ({})); window.alert(d.error || 'That did not work. Try again.'); return }
    router.push('/admin')
  }

  // Resend the booking confirmation. One email, no side effects — the route
  // deliberately avoids finalizeBooking so it can't mint a second door code.
  //
  // ⚠️ Reports the SERVER's answer, never "sent" on any resolved fetch. The
  // route distinguishes a disabled template from a missing API key from a
  // provider rejection, and all three are non-sends; a cheerful green tick on
  // one of them is how somebody waits all afternoon for an email that never
  // left. See kiosk-summon-ack.
  const handleResendConfirmation = async (id: string) => {
    setResending(id); setResendMsg(null)
    try {
      const res = await fetch(`/api/admin/bookings/${id}/resend-confirmation`, { method: 'POST' })
      const d = await res.json().catch(() => ({} as any))
      if (!res.ok) {
        setResendMsg({ id, ok: false, text: d.error || 'Could not resend that confirmation.' })
      } else {
        setResendMsg({
          id, ok: true,
          text: `Sent to ${d.to}.${d.hasManageLink
            ? ' It includes their "view or change my booking" link.'
            : ' ⚠️ This booking has no manage token, so the email has NO self-service link — run migration 101.'}`,
        })
      }
    } catch {
      setResendMsg({ id, ok: false, text: 'Something went wrong — nothing was sent.' })
    } finally {
      setResending(null)
    }
  }

  // Text the reminder + check-in link (one SMS, no door-code minting — see the
  // route). Reports the server's answer, same as the email resend above.
  const handleTextCheckin = async (id: string) => {
    setResending(id); setResendMsg(null)
    try {
      const res = await fetch(`/api/admin/bookings/${id}/text-checkin`, { method: 'POST' })
      const d = await res.json().catch(() => ({} as any))
      setResendMsg(res.ok
        ? { id, ok: true, text: `Texted ${d.to}.${d.hasCheckInLink ? ' It includes their check-in link.' : ' ⚠️ This booking has no check-in link.'}` }
        : { id, ok: false, text: d.error || 'Could not send that text.' })
    } catch {
      setResendMsg({ id, ok: false, text: 'Something went wrong — nothing was sent.' })
    } finally {
      setResending(null)
    }
  }

  const handleCancel = async (id: string) => {
    if (!confirm('Cancel this booking?')) return
    // Money resolution: credit first (refund-avoidance), else refund, else neither.
    const credit = confirm('Add the booking amount to their account as studio credit?\n\nOK = issue non-expiring studio credit (no refund)\nCancel = don’t credit (you can choose refund next)')
    const refund = credit ? false : confirm('Refund the payment to the card instead?\n\nOK = refund the full amount now\nCancel = neither (cancel only)')
    const notifyCustomer = confirm('Email the customer to let them know it was cancelled?\n\nOK = send the cancellation email\nCancel = cancel quietly (no email)')
    setCancelling(id)
    const res = await fetch(`/api/admin/bookings/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'cancelled', notifyCustomer, refund, credit }),
    })
    const data = await res.json().catch(() => ({}))
    setCancelling(null)
    if (credit && data?.credit) {
      if (data.credit.ok) alert(`$${((data.credit.amountCents || 0) / 100).toFixed(2)} added to their account as studio credit (never expires, auto-applies at their next booking).`)
      else alert(`Booking cancelled, but credit wasn't added: ${data.credit.error || 'unknown error'}`)
    } else if (refund && data?.refund) {
      if (data.refund.ok) alert(`Refunded $${((data.refund.amountCents || 0) / 100).toFixed(2)} to the card. If someone else paid, they've been notified.`)
      else alert(`Booking cancelled, but the refund didn't go through: ${data.refund.error || 'unknown error'}. Issue it in Square directly.`)
    }
    fetchBookings()
    if (detailBooking?.id === id) setDetailBooking(null)
  }

  // Mark a booking as a no-show (member didn't show and didn't cancel). Keeps the
  // detail modal open so you can approve Plus credit if/when they reach out.
  const markNoShow = async (id: string) => {
    if (!confirm('Mark this booking as a no-show?\n\nThey didn’t show and didn’t cancel. You can approve studio credit afterward if they reach out.')) return
    setNoShowBusy(id)
    const res = await fetch(`/api/admin/bookings/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'no_show' }),
    })
    setNoShowBusy(null)
    if (res.ok) {
      setDetailBooking(b => b && b.id === id ? { ...b, status: 'no_show' } : b)
      fetchBookings(true)
    } else {
      const d = await res.json().catch(() => ({}))
      alert(d.error || 'Could not mark no-show.')
    }
  }

  // Approve the Plus cancellation-protection credit for a no-show (manual).
  const approveNoShowCredit = async (id: string) => {
    if (!confirm('Approve full studio credit for this no-show?\n\nAdds the booking’s full value to their account as non-expiring studio credit.')) return
    setNoShowBusy(id)
    const res = await fetch(`/api/admin/bookings/${id}/no-show-credit`, { method: 'POST' })
    const data = await res.json().catch(() => ({}))
    setNoShowBusy(null)
    if (res.ok) alert(`$${((data.amountCents || 0) / 100).toFixed(2)} studio credit added to their account.`)
    else alert(data.error || 'Could not add credit.')
  }

  // Waive an unpaid charge: delete the Square payment link (which also cancels
  // its order) and clear the line off the booking.
  //
  // ⚠️ Square payment links NEVER EXPIRE. Deciding not to charge someone used to
  // leave a live link they could still tap and a row reading "… (UNPAID)" on the
  // booking forever. This is the missing waive.
  const handleCancelLink = async (bookingId: string, addOnId: string, label: string) => {
    if (!confirm(`Cancel the unpaid "${label}" charge?\n\nThis deletes the Square payment link so it can never be paid, and removes the line from the booking. It does NOT refund anything — a paid line can't be cancelled this way.`)) return
    setCancellingLink(addOnId)
    try {
      const res  = await fetch(`/api/admin/bookings/${bookingId}/cancel-link`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ addOnId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { alert(data.error || 'Could not cancel that link.'); return }
      alert(`Cancelled ${data.cancelled?.label ?? label} ($${Number(data.cancelled?.amount ?? 0).toFixed(2)}).\n\n${data.note ?? ''}`)
      fetchBookings()
    } finally {
      setCancellingLink(null)
    }
  }

  // 2026-10-07: a full-warehouse buyout has no set (set_id null). The modal used
  // to show it as "Set A" (first option, since '' matched nothing) and price
  // added time at the $40 set rate instead of the buyout rate. It now has its
  // own option and rate. 'Full Studio Takeover' is the name the PATCH route
  // already maps back to set_id null.
  const setNameOf = (b: Booking) => b.sets?.name || 'Full Studio Takeover'
  const editRateFor = (name: string, b: Booking | null) =>
    name === 'Full Studio Takeover' ? (Number(buyoutRate) || 400) : effectiveRateFor(name, b, SET_RATES)

  const openEdit = async (b: Booking) => {
    // The buyout rate is otherwise only loaded on the Sets tab — fetch it before
    // the modal prices anything, so both sides of editDiff use the real rate.
    let buyoutHr = Number(buyoutRate) || 400
    if (!b.sets) {
      try {
        const r = await fetch('/api/admin/settings?key=buyout_rate')
        const d = r.ok ? await r.json() : null
        if (d?.value) { buyoutHr = Number(d.value) || buyoutHr; setBuyoutRate(String(d.value)) }
      } catch { /* keep the default */ }
    }
    setEditBooking(b)
    setEditState({
      setName:   setNameOf(b),
      date:      localDateStr(b.start_time),
      startHour: localHour(b.start_time),
      endHour:   localHour(b.end_time),
      notes:     b.notes || '',
      sendSms:   true,
    })
    // Baseline for editDiff — the set-time value of the window as it stands,
    // computed with the same helpers the form uses so an untouched booking
    // subtracts to exactly zero. See the editDiff comment for why this is not
    // total_amount.
    // ⚠️ effectiveRateFor, matching editRate below — both sides of editDiff must
    // use the same arithmetic or an untouched booking stops cancelling to zero.
    // Uses the booking's ORIGINAL set; changing the set in the form is supposed
    // to move the difference, changing nothing is not.
    setEditOrigTotal(Math.max(
      spanHours(localHour(b.start_time), localHour(b.end_time)) * (b.sets ? editRateFor(setNameOf(b), b) : buyoutHr),
      0,
    ))
    // A booking already outside business hours has to open with the full clock
    // showing, or its <select> would have no <option> for its own value and a
    // plain SAVE would move the session without anyone touching the time.
    setEditAnyTime(!inBusinessHours(localHour(b.start_time)) || !inBusinessHours(localHour(b.end_time)))
    setEditCards([]); setEditCard(null); setEditSquareCustId(null)
    setEditPayLink(null); setEditError(''); setEditAction(null); setEditCopied(false)
    setEditShareFloor(false); setEditOverridable(false)
    setEditSmsStatus(null); setEditChargeSuccess(false); setTextConfirmMsg(null)
    setEditDoorCode(null)

    // Look up saved cards ROBUSTLY: searches every Square profile for this
    // customer's email (handles duplicate Square records) plus the card saved on
    // the booking itself, and returns each card with its OWNING profile so the
    // charge can pair them correctly.
    try {
      const cr   = await fetch(`/api/admin/booking-cards?bookingId=${b.id}`)
      const cd   = await cr.json()
      const list = (cd.cards || []) as SquareCard[]
      setEditCards(list)
      setEditCard(list[0] ?? null)
      setEditSquareCustId(list[0]?.squareCustomerId ?? null)
    } catch { /* leave cards empty → keyed-entry fallback still works */ }
  }

  // Send the booking's CURRENT door code to the customer. Sends what is already
  // on the row — it never mints one, because igloohome PINs cannot be revoked.
  //
  // ⚠️ Reports each channel separately. The route knows whether the text and the
  // email actually left, and "sent" over a half-delivery is how somebody ends up
  // certain a guest was told when they weren't.
  const handleSendDoorCode = async (id: string) => {
    setDoorSending(true); setDoorSendMsg(null)
    try {
      const res = await fetch(`/api/admin/bookings/${id}/send-door-code`, { method: 'POST' })
      const d = await res.json().catch(() => ({} as any))
      if (!res.ok) {
        setDoorSendMsg({ ok: false, text: d.error || 'Could not send that code.' })
      } else {
        const went = [d.smsOk ? 'texted' : null, d.emailOk ? 'emailed' : null].filter(Boolean).join(' and ')
        setDoorSendMsg({
          ok: true,
          text: d.partial
            ? `Partly sent — ${went}. The other channel failed; check the logs before assuming they have it.`
            : `Code ${went} to the customer.`,
        })
      }
    } catch {
      setDoorSendMsg({ ok: false, text: 'Something went wrong — assume they were not sent it.' })
    } finally {
      setDoorSending(false)
    }
  }

  const handleEditSave = async () => {
    if (!editBooking || editAction) return
    setEditAction('save'); setEditError('')
    const res  = await fetch(`/api/admin/bookings/${editBooking.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        start_time:   hourToISO(editState.date, editState.startHour),
        end_time:     endHourToISO(editState.date, editState.startHour, editState.endHour),
        setName:      editState.setName,
        notes:        editState.notes,
        force:        editShareFloor || undefined,
        // ⚠️ total_amount is deliberately NOT sent. This used to write
        // editNewTotal — the modal's own SET_RATES arithmetic — on a button
        // that moves no money, so shortening a booking silently rewrote what
        // the record said the customer paid, with no refund and no prompt.
        // (Cost: a real booking's total dropped 130 -> 97.50 while Square still
        // held the full amount. Only base_amount made it recoverable.)
        //
        // Every other button here already follows this rule: SEND LINK saves
        // without the total, CHARGE lets the charge endpoint INCREMENT it once the
        // payment clears, and TEXT TO CONFIRM doesn't save at all. SAVE ONLY was
        // the lone exception. The price changes when money changes, never here.
      }),
    })
    const data = await res.json()
    if (!res.ok) { setEditError(data.error || 'Failed to save'); setEditOverridable(!!data.overridable); setEditAction(null); return }
    setEditAction(null)
    fetchBookings()
    // A moved window mints a fresh door code and the old one dies at the old end
    // time. Nothing texts it, so keep the modal open until the admin has seen it.
    if (data.doorCode || data.doorCodeBack) {
      setEditDoorCode({ front: data.doorCode ?? null, back: data.doorCodeBack ?? null })
      return
    }
    setEditBooking(null)
    if (detailBooking?.id === editBooking.id) setDetailBooking(null)
  }

  const handleEditLink = async () => {
    if (!editBooking || editAction || editDiff <= 0) return
    setEditAction('link'); setEditError('')
    // Save booking first (without updating total — they haven't paid yet)
    const saveRes = await fetch(`/api/admin/bookings/${editBooking.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        start_time: hourToISO(editState.date, editState.startHour),
        end_time:   endHourToISO(editState.date, editState.startHour, editState.endHour),
        setName:    editState.setName,
        notes:      editState.notes,
        force:      editShareFloor || undefined,
      }),
    })
    if (!saveRes.ok) {
      const d = await saveRes.json()
      setEditError(d.error || 'Failed to update booking'); setEditOverridable(!!d.overridable); setEditAction(null); return
    }
    // 2026-10-21 — describe WHAT changed, so Balances, the paid push and the
    // reminder text say "Extended 11 AM–5 PM → 11 AM–6 PM", not a generic label.
    const changeLabel = (() => {
      const t = (h: number) => fmt12(h).replace(':00 ', ' ')
      const oS = localHour(editBooking.start_time), oE = localHour(editBooking.end_time)
      const nS = editState.startHour, nE = editState.endHour
      const parts: string[] = []
      if (editState.setName !== setNameOf(editBooking)) parts.push(`${setNameOf(editBooking)} → ${editState.setName}`)
      if (editState.date !== localDateStr(editBooking.start_time)) {
        const d = (ds: string) => new Date(ds + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
        parts.push(`${d(localDateStr(editBooking.start_time))} → ${d(editState.date)}`)
      }
      if (oS !== nS || oE !== nE) {
        const verb = nE - nS > oE - oS ? 'Extended' : 'Changed'
        parts.push(`${verb} ${t(oS)}–${t(oE)} → ${t(nS)}–${t(nE)}`)
      }
      return parts.length ? parts.join(', ') : 'Booking change balance'
    })()
    // Create payment link
    const linkRes = await fetch(`/api/admin/bookings/${editBooking.id}/payment-link`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount:       editDiff,
        description:  `Made Kulture — ${editState.setName}: ${changeLabel}`,
        phone:        editBooking.customers?.phone || '',
        customerName: editBooking.customers?.name || '',
        sendSms:      editState.sendSms,
        // ⚠️ 2026-10-21: without `lines` the route mints the link and RECORDS
        // NOTHING — no unpaid add-on, so the booking showed no balance, the edit
        // modal read "No change" (the new end time was already saved above), the
        // unpaid-link reminder couldn't see it, and the Square webhook had nothing
        // to reconcile when it was paid (Tre Slater, +1 hr on a buyout). Add
        // Charge always sent lines; this path didn't.
        lines: [{ label: changeLabel, amount: editDiff, quantity: 1 }],
      }),
    })
    const linkData = await linkRes.json()
    if (!linkRes.ok) { setEditError(linkData.error || 'Failed to create payment link'); setEditAction(null); return }
    setEditPayLink(linkData.url)
    if (editState.sendSms) setEditSmsStatus(linkData.smsError || 'sent')
    setEditAction(null)
    fetchBookings()
  }

  // Text the guest a confirm-and-pay link for the extra time instead of charging
  // them outright. Deliberately does NOT save the booking first: the customer's
  // tap is what moves end_time (and refreshes their door code, and re-checks
  // staffing coverage). Saving here would hand out time nobody has paid for.
  const handleEditTextConfirm = async () => {
    if (!editBooking || editAction || !editIsPureExtension) return
    setEditAction('text'); setEditError(''); setTextConfirmMsg(null)
    try {
      const res = await fetch(`/api/admin/bookings/${editBooking.id}/extension`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hours: editAddedHours, kind: 'extend' }),
      })
      const d = await res.json()
      if (res.ok && d.success) {
        setTextConfirmMsg(`Sent to ${d.sentTo} — ${d.durationLabel} for $${Number(d.amount).toFixed(2)}. The booking moves when they confirm.`)
      } else {
        setEditError(d.error || 'Could not send the text.')
      }
    } catch {
      setEditError('Connection problem — try again.')
    }
    setEditAction(null)
  }

  // ⚠️ 2026-12-18: EDIT BOOKING → charge SAVES the new times first and charges
  // second. When the card was declined the new end time stayed, so the guest
  // got time nobody paid for — and a later kiosk ADD TIME stacked on top of it
  // (Chinonso, Set A: paid to 2:30, booking said 3:00). Now a failed or
  // abandoned charge puts the booking back exactly as it was.
  const snapshotOf = (b: Booking): EditSnapshot => ({
    id: b.id, start_time: b.start_time, end_time: b.end_time,
    setName: setNameOf(b), notes: (b as any).notes ?? '',
  })
  const revertEdit = async (snap: EditSnapshot): Promise<boolean> => {
    try {
      const res = await fetch(`/api/admin/bookings/${snap.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          start_time: snap.start_time, end_time: snap.end_time,
          setName: snap.setName, notes: snap.notes, force: true,
        }),
      })
      return res.ok
    } catch { return false } finally { fetchBookings() }
  }
  const revertMsg = (ok: boolean) => ok
    ? ' Nothing was charged, so the booking was put back to its original time.'
    : ' ⚠️ Nothing was charged, but the booking could NOT be put back — it still shows the new time. Fix it by hand.'

  const handleEditCharge = async () => {
    if (!editBooking || editAction || editDiff <= 0 || !editCard || !editCard.squareCustomerId) return
    setEditAction('charge'); setEditError('')
    const snap = snapshotOf(editBooking)
    // Save booking first
    const saveRes = await fetch(`/api/admin/bookings/${editBooking.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        start_time: hourToISO(editState.date, editState.startHour),
        end_time:   endHourToISO(editState.date, editState.startHour, editState.endHour),
        setName:    editState.setName,
        notes:      editState.notes,
        force:      editShareFloor || undefined,
      }),
    })
    if (!saveRes.ok) {
      const d = await saveRes.json()
      setEditError(d.error || 'Failed to update booking'); setEditOverridable(!!d.overridable); setEditAction(null); return
    }
    // Charge card
    const chargeRes = await fetch(`/api/admin/bookings/${editBooking.id}/charge`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        squareCardId:     editCard.id,
        squareCustomerId: editCard.squareCustomerId,
        amount:           editDiff,
        description:      `Made Kulture — ${editState.setName} Booking Extension`,
        phone:            editBooking.customers?.phone || '',
        customerName:     editBooking.customers?.name || '',
        email:            editBooking.customers?.email || '',
        sendSms:          editState.sendSms,
        // ⚠️ No newTotal. The server increments total_amount by the amount it
        // actually charged. Sending an absolute total from here meant the client's
        // set-rate arithmetic became the record — which wiped equipment add-ons
        // and fees off the booking the moment you charged for extra time.
      }),
    })
    const chargeData = await chargeRes.json().catch(() => ({}))
    if (!chargeRes.ok) {
      const ok = await revertEdit(snap)
      setEditError((chargeData.error || 'Charge failed.') + revertMsg(ok)); setEditAction(null); return
    }
    // The charge succeeded but the total may not have moved — the server pushes
    // an alert too, but say it here while the person who did it is still looking.
    if (chargeData.totalWarning) setEditError(chargeData.totalWarning)
    if (editState.sendSms) setEditSmsStatus(chargeData.smsError || 'sent')
    setEditChargeSuccess(true); setEditAction(null)
    fetchBookings()
    if (detailBooking?.id === editBooking.id) setDetailBooking(null)
    setTimeout(() => { setEditBooking(null); setEditChargeSuccess(false); setEditSmsStatus(null) }, 2500)
  }

  // Charge a card the admin keys in on the spot (no saved card required).
  // Save the new times/set first (without touching the total — the charge
  // endpoint bumps total_amount only once the payment clears), then open the
  // keyed-card modal for the difference.
  const openEditManualCharge = async () => {
    if (!editBooking || editAction || editDiff <= 0) return
    setEditAction('charge'); setEditError('')
    const snap = snapshotOf(editBooking)
    const saveRes = await fetch(`/api/admin/bookings/${editBooking.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        start_time: hourToISO(editState.date, editState.startHour),
        end_time:   endHourToISO(editState.date, editState.startHour, editState.endHour),
        setName:    editState.setName,
        notes:      editState.notes,
        force:      editShareFloor || undefined,
      }),
    })
    if (!saveRes.ok) {
      const d = await saveRes.json().catch(() => ({}))
      setEditError(d.error || 'Failed to update booking'); setEditOverridable(!!d.overridable); setEditAction(null); return
    }
    setEditAction(null)
    setChargeCardFor({
      amount:      editDiff,
      title:       'CHARGE CARD',
      description: `Made Kulture — ${editState.setName} Booking Extension`,
      bookingId:   editBooking.id,
      // No newTotal — charge-manual increments by the amount it charged. See
      // handleEditCharge.
      customerId:  editBooking.customer_id,
      email:       editBooking.customers?.email,
      phone:       editBooking.customers?.phone,
      name:        editBooking.customers?.name,
      revertTo:    snap,
    })
  }

  const closeModal = () => { setShowManual(false); resetModal() }
  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) closeModal()
  }

  // ── Derived ──────────────────────────────────────────────────────────────────

  const now        = new Date()
  const upcoming   = bookings.filter(b => new Date(b.start_time) >= now && b.status !== 'cancelled')
  const past       = bookings.filter(b => new Date(b.start_time) < now  || b.status === 'cancelled')
  const displayed  = tab === 'upcoming' ? upcoming : tab === 'past' ? past : bookings
  const confirmed  = bookings.filter(b => b.status === 'confirmed')
  const thisMonth  = confirmed.filter(b => {
    const d = new Date(b.start_time)
    return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear()
  })
  const revenueTotal      = confirmed.reduce((s, b) => s + (b.total_amount || 0), 0)
  const revenueThisMonth  = thisMonth.reduce((s, b)  => s + (b.total_amount || 0), 0)

  // ── Square-sourced collected revenue (money actually in the account) ──────────
  const rev: Record<string, { gross: number; net: number; count: number }> = revenue || {}
  const ymKey = (y: number, m: number) => `${y}-${String(m + 1).padStart(2, '0')}`
  const curY = now.getFullYear(), curM = now.getMonth()
  const prevM = new Date(curY, curM - 1, 1)
  const sumYearThrough = (y: number, throughM: number) => {
    let s = 0
    for (let m = 0; m <= throughM; m++) s += rev[ymKey(y, m)]?.net || 0
    return s
  }
  const sqThisMonth     = rev[ymKey(curY, curM)]?.net || 0
  const sqLastMonth     = rev[ymKey(prevM.getFullYear(), prevM.getMonth())]?.net || 0
  const sqThisYear      = sumYearThrough(curY, curM)
  const sqLastYearSame  = sumYearThrough(curY - 1, curM)
  const sqYoyPct        = sqLastYearSame ? ((sqThisYear - sqLastYearSame) / sqLastYearSame) * 100 : null
  const revLoaded       = revenue !== null
  const money0          = (n: number) => `$${Math.round(n).toLocaleString()}`

  // 2026-10-07: the date goes on the button — the form opens on tomorrow, and a
  // booking meant for the 19th went in for the 8th because nobody re-read it.
  const manualDateLabel = (() => {
    const d = new Date(`${manual.date}T12:00:00`)
    return isNaN(d.getTime()) ? '' : ' · ' + d.toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' }).replace(',', '').toUpperCase()
  })()
  const submitLabel = submitSuccess ? 'BOOKING ADDED'
    : submitting ? 'PROCESSING...'
    : chargeMode === 'card-on-file' && selectedCard
      ? `BOOK & CHARGE ${selectedCard.brand?.replace('_', ' ')} **** ${selectedCard.last4} · $${manualTotal}${manualDateLabel}`
      : chargeMode === 'link' ? `BOOK & TEXT $${manualTotal} LINK${manualDateLabel}`
      : `ADD BOOKING (NO CHARGE)${manualDateLabel}`

  // Edit modal derived values
  const editSlots     = editAnyTime ? ANY_TIME_SLOTS : TIME_SLOTS
  const editEndSlots  = editAnyTime
    ? rotateFrom(editSlots, editState.startHour)
    : editSlots.filter(h => h > editState.startHour)
  const editOvernight = editState.endHour <= editState.startHour

  // Manual "add booking" modal — same off-hours rules as the edit modal
  const manualSlots    = manualAnyTime ? ANY_TIME_SLOTS : TIME_SLOTS
  const manualEndSlots = manualAnyTime
    ? rotateFrom(manualSlots, manual.startHour)
    : manualSlots.filter(h => h > manual.startHour)
  const editDuration = spanHours(editState.startHour, editState.endHour)
  // The rate THIS customer pays, guest surcharge included — see effectiveRateFor.
  const editRate     = editRateFor(editState.setName, editBooking)
  const editNewTotal = Math.max(editDuration * editRate, 0)

  // ⚠️ The baseline is the booking's ORIGINAL SET TIME, not total_amount.
  //
  // editNewTotal is set-rate × hours and nothing else. total_amount also carries
  // equipment add-ons, one-off fees, guest fees and past overtime — none of which
  // change when you move the window. Subtracting the two compared unlike things:
  //
  //   Vintage 6–8pm, $80 of time + a $25 light = $105 recorded.
  //   Modal showed "DIFFERENCE −$25.00" on a booking nobody had touched, and the
  //   label under it invited you to charge the customer for the light twice.
  //
  //   Worse, extending it to 3 hrs asked for $120 − $105 = $15 when the extra
  //   hour is worth $40 — a silent $25 UNDERCHARGE, every time, on any booking
  //   with an add-on.
  //
  // editOrigTotal is snapshotted in openEdit() from the SAME SET_RATES/spanHours
  // arithmetic that produces editNewTotal, so the two cancel exactly: an untouched
  // booking always reads "No change", and a custom or unknown set rate cancels out
  // instead of leaking into the difference. Consistency on both sides of the
  // subtraction matters more here than either side being independently right.
  const editDiff     = editBooking ? editNewTotal - editOrigTotal : 0

  // "Text to confirm" only makes sense when the edit is PURELY extra time on the
  // end of an unchanged booking — same set, same day, same start. Anything else
  // is a reschedule, and the confirm endpoint (which re-plans from the booking's
  // current end_time) would apply something different from what's on screen.
  const editAddedHours = editBooking
    ? spanHours(editState.startHour, editState.endHour) - spanHours(editState.startHour, localHour(editBooking.end_time))
    : 0
  const editIsPureExtension = !!editBooking
    && editAddedHours > 0
    && editState.setName === setNameOf(editBooking)
    && editState.date === localDateStr(editBooking.start_time)
    && editState.startHour === localHour(editBooking.start_time)

  // Calendar
  const isToday     = calDate === todayStr()
  const dayBookings = bookings.filter(b => b.status !== 'cancelled' && localDateStr(b.start_time) === calDate)

  // Calendar view-mode helpers
  const calNav = (dir: number) => setCalDate(d => calMode === 'month' ? addMonths(d, dir) : addDays(d, dir * (calMode === 'week' ? 7 : 1)))
  const bkByDate: Record<string, Booking[]> = {}
  bookings.filter(b => b.status !== 'cancelled').forEach(b => {
    const d = localDateStr(b.start_time); (bkByDate[d] ||= []).push(b)
  })
  const sortByStart = (a: Booking, b: Booking) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime()
  // Tours on the calendar: pending (not yet decided) and approved. Declined and
  // cancelled ones stay on the Inbox TOURS tab and off the calendar.
  const byStart = (a: { start_time: string }, b: { start_time: string }) =>
    new Date(a.start_time).getTime() - new Date(b.start_time).getTime()
  const calTours = tours.filter(t => t.status === 'pending' || t.status === 'approved')
  const dayTours = calTours.filter(t => localDateStr(t.start_time) === calDate)
  const trByDate: Record<string, TourRequest[]> = {}
  calTours.forEach(t => { const d = localDateStr(t.start_time); (trByDate[d] ||= []).push(t) })
  // Closures by Central date (a multi-day closure lands on every day it covers).
  const clByDate: Record<string, Occurrence[]> = {}
  closures.forEach(c => datesCovered(c.startISO, c.endISO).forEach(d => { (clByDate[d] ||= []).push(c) }))
  const dayClosures = clByDate[calDate] || []
  const setIdByName = (name: string) => closureSets.find(x => x.name === name)?.id
  const closureHits = (c: Occurrence, setName: string) => !c.setIds || (!!setIdByName(setName) && c.setIds.includes(setIdByName(setName)!))
  // A closure's hours on ONE day, clamped to 0–24 (an all-day closure → 0–24).
  const closureSpanOn = (c: Occurrence, d: string) => {
    const s = localDateStr(c.startISO) < d ? 0 : localHour(c.startISO)
    const e = localDateStr(c.endISO) > d ? 24 : localHour(c.endISO)
    return { s, e, allDay: s === 0 && e === 24 }
  }
  const fmt12h = (h: number) => (h === 0 || h === 24 ? '12:00 AM' : fmt12(h))
  const closureLine = (c: Occurrence, d: string) => {
    const { s, e, allDay } = closureSpanOn(c, d)
    const when = allDay ? 'All day' : `${fmt12h(s)}–${fmt12h(e)}`
    return `${when} · ${c.setNames?.length ? c.setNames.join(', ') : 'Whole studio'}`
  }
  const closureTitle = (c: Occurrence) => c.kind === 'holiday' ? (c.publicLabel || 'Holiday').replace(/^Closed for /, '').toUpperCase() : (c.publicLabel || c.note || 'Blocked').toUpperCase()

  const calHeaderLabel = calMode === 'day' ? fmtCalHeader(calDate)
    : calMode === 'week' ? weekLabel(calDate)
    : calMode === 'month' ? monthLabel(calDate)
    : fmtCalHeader(calDate)
  const nowTop      = (nowHour - CAL_START) * SLOT_H * 2

  // ── Render ───────────────────────────────────────────────────────────────────

  // Dashboard views switch in place (no page load); see navLink for the rest.
  const navView = (v: typeof view, icon: string, label: string, indent = false) => (
    <button key={v} onClick={() => { setView(v); if (isMobile) setSidebarOpen(false) }} style={{
      width: '100%', display: 'flex', alignItems: 'center', gap: 10,
      background: view === v ? 'rgba(255,255,255,0.07)' : 'transparent', border: 'none',
      borderLeft: view === v ? '2px solid #fff' : '2px solid transparent',
      padding: indent ? '9px 12px 9px 22px' : '9px 12px', cursor: 'pointer', textAlign: 'left' as const,
      fontFamily: 'Inter, sans-serif', fontSize: 13,
      color: view === v ? '#fff' : NAV_DIM,
    }}>
      <span style={{ width: 16, textAlign: 'center' as const, flexShrink: 0 }}>{icon}</span>{label}
    </button>
  )

  return (
    <div style={{ background: '#080808', minHeight: 'var(--vh-full)', color: '#fff', fontFamily: 'Inter, sans-serif' }}>

      {/* ── MOBILE TOP BAR ──────────────────────────────────────────────────── */}
      {isMobile && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, height: 54, zIndex: 55,
          background: '#080808', borderBottom: '1px solid rgba(255,255,255,0.08)',
          display: 'flex', alignItems: 'center', gap: 12, padding: '0 16px',
        }}>
          <button onClick={() => setSidebarOpen(o => !o)} aria-label="Menu" style={{ background: 'transparent', border: 'none', color: '#fff', fontSize: 22, cursor: 'pointer', lineHeight: 1, padding: 4 }}>☰</button>
          <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 18, letterSpacing: '0.05em' }}>MADE KULTURE <span style={{ fontSize: 10, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.3)' }}>/ ADMIN</span></div>
        </div>
      )}
      {/* Backdrop when drawer open on mobile */}
      {isMobile && sidebarOpen && (
        <div onClick={() => setSidebarOpen(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 55 }} />
      )}

      {/* ── SIDEBAR ─────────────────────────────────────────────────────────── */}
      <div style={{
        position: 'fixed', left: 0, top: 0, bottom: 0, width: 220,
        background: '#080808', borderRight: '1px solid rgba(255,255,255,0.06)',
        display: 'flex', flexDirection: 'column', zIndex: 60,
        transform: isMobile && !sidebarOpen ? 'translateX(-100%)' : 'translateX(0)',
        transition: 'transform 0.25s ease',
        boxShadow: isMobile && sidebarOpen ? '0 0 40px rgba(0,0,0,0.6)' : 'none',
      }}>
        {/* Wordmark */}
        <div style={{ padding: '28px 24px 24px' }}>
          <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 20, letterSpacing: '0.05em', color: '#fff', lineHeight: 1 }}>
            MADE KULTURE
          </div>
          <div style={{ fontSize: 10, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.25)', marginTop: 3 }}>/ ADMIN</div>
          <div style={{ marginTop: 12, width: 24, height: 2, background: '#d4a843' }} />
        </div>

        {/* Nav */}
        <nav style={{ flex: 1, padding: '4px 12px', overflowY: 'auto' }}>

          {/* Grouped by what you're doing, not by when it was built (2026-09-27).
              Mirror any change in components/AdminShell.tsx — the two-sidebars gotcha. */}
          {/* Bookings group */}
          <button onClick={() => setBookingsOpen(o => !o)} style={{
            width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            background: 'transparent', border: 'none', cursor: 'pointer',
            padding: '6px 12px 6px 14px', color: 'rgba(255,255,255,0.25)',
            fontFamily: 'Inter, sans-serif', fontSize: 10, fontWeight: 600, letterSpacing: '0.15em',
          }}>
            BOOKINGS <span style={{ fontSize: 8 }}>{bookingsOpen ? '▲' : '▼'}</span>
          </button>
          {bookingsOpen && (
            <div>
              {([['list', '≡', 'List View'], ['calendar', '⊡', 'Calendar']] as const).map(([v, icon, label]) => navView(v, icon, label, true))}
              {navLink('/admin/balances', '$', 'Balances', undefined, <BalancesBadge />)}
            </div>
          )}

          {navHdr('MESSAGES')}
          {navLink('/admin/inbox', 'J', 'June Inbox', '#d4a843')}
          {navLink('/admin/texts', '✆', 'Texts')}
          {navLink('/admin/notifications', '!', 'Notifications')}

          {navHdr('INSIGHTS')}
          {navLink('/admin/traffic', '◔', 'Traffic')}
          {navView('revenue', '📈', 'Revenue')}
          {navLink('/admin/community', '◉', 'Community')}
          {navLink('/admin/partners', '⇄', 'Partners')}

          {navHdr('CUSTOMERS')}
          {navView('customers', '👤', 'Client List')}
          {navLink('/admin/standing', '★', 'Account Standing')}
          {navLink('/admin/plus', '+', 'Plus Members', '#d4a843')}
          {navLink('/admin/credit', '$', 'Credit & Rewards')}
          {navLink('/admin/signups', '✉', 'Recent Signups')}

          {navHdr('COMMUNITY')}
          {navLink('/admin/poses', '◐', 'Pose Guide')}
          {navLink('/admin/portfolio', '🖼', 'Portfolio')}
          {navLink('/admin/open-calls', '◎', 'Open Calls')}
          {navLink('/admin/directory', '✦', 'Creative Directory')}
          {navLink('/admin/listings', '🏷', 'Service Listings')}
          {navLink('/admin/gigs', '$', 'Gigs')}
          {navLink('/admin/rosters', '☰', 'Company Rosters')}
          {navLink('/admin/roles', '◆', 'Directory Roles')}

          {navHdr('NOMAD')}
          {navLink('/admin/nomad?tab=applications', '✈', 'Applications')}
          {navLink('/admin/nomad?tab=members', '◉', 'Members')}
          {navLink('/admin/nomad?tab=stays', '☾', 'Stays')}
          {navLink('/admin/nomad?tab=flights', '↗', 'Flights')}
          {navLink('/admin/nomad?tab=credit', '$', 'Studio Credit')}
          {navLink('/admin/nomad?tab=house', '▤', 'This Week')}
          {navLink('/admin/nomad?tab=houses', '⌂', 'Houses')}
          {navLink('/admin/nomad?tab=settings', '⚙', 'Settings')}

          {navHdr('STUDIO')}
          {navView('sets', '▦', 'Products & Pricing')}
          {navLink('/admin/set-care', '✎', 'Set Care')}
          {navLink('/admin/drops', '◇', 'Set Drops')}
          {navLink('/admin/minis', '◷', 'Mini Sessions')}
          {navLink('/admin/promos', '🏷', 'Promo Codes')}
          {navLink('/admin/jukebox', '♪', 'Jukebox')}

          {navHdr('WEBSITE')}
          {navLink('/admin/website', '🌐', 'Website Editor →', '#d4a843')}

          {navHdr('MARKETING')}
          {navLink('/admin/marketing', '📣', 'Email Campaign')}

          {navHdr('STAFFING')}
          {navLink('/admin/onboarding', '🎓', 'Onboarding')}
          {navLink('/admin/workers', '👥', 'Workers')}
          {navLink('/admin/shifts', '🗓', 'Shifts')}
          {navLink('/admin/payroll', '💵', 'Payroll')}

          {/* SETTINGS (collapsible — rarely needed) */}
          <button onClick={() => setSettingsOpen(o => !o)} style={{
            width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            background: 'transparent', border: 'none', cursor: 'pointer',
            padding: '14px 12px 6px 14px', color: 'rgba(255,255,255,0.25)',
            fontFamily: 'Inter, sans-serif', fontSize: 10, fontWeight: 600, letterSpacing: '0.15em',
          }}>
            SETTINGS <span style={{ fontSize: 8 }}>{settingsOpen ? '▲' : '▼'}</span>
          </button>
          {settingsOpen && (
            <div>
              {([['emails', '✉', 'Emails'], ['usage', '📊', 'Usage'], ['legal', '§', 'Legal'], ['profile', '⊙', 'Account']] as const).map(([v, icon, label]) => (
                <button key={v} onClick={() => { setView(v); if (isMobile) setSidebarOpen(false) }} style={{
                  width: '100%', display: 'flex', alignItems: 'center', gap: 10,
                  background: view === v ? 'rgba(255,255,255,0.07)' : 'transparent', border: 'none',
                  borderLeft: view === v ? '2px solid #fff' : '2px solid transparent',
                  padding: '9px 12px', cursor: 'pointer', textAlign: 'left' as const,
                  fontFamily: 'Inter, sans-serif', fontSize: 13,
                  color: view === v ? '#fff' : 'rgba(255,255,255,0.45)',
                }}>
                  <span style={{ width: 16, textAlign: 'center' as const, flexShrink: 0 }}>{icon}</span>{label}
                </button>
              ))}
              {navLink('/admin/funding', '$', 'Funding Tracker')}
              <a href="/admin/stack" style={{
                width: '100%', display: 'flex', alignItems: 'center', gap: 10, boxSizing: 'border-box' as const,
                background: 'transparent', borderLeft: '2px solid transparent', textDecoration: 'none',
                padding: '9px 12px', fontFamily: 'Inter, sans-serif', fontSize: 13, color: 'rgba(255,255,255,0.45)',
              }}>
                <span style={{ width: 16, textAlign: 'center' as const, flexShrink: 0 }}>⚙</span>Services & Stack
              </a>
            </div>
          )}
        </nav>

        {/* Bottom actions */}
        <div style={{ padding: '16px 12px', borderTop: '1px solid rgba(255,255,255,0.06)', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <button onClick={() => { resetModal(); setShowManual(true) }} style={{
            background: '#fff', border: 'none', padding: '10px', cursor: 'pointer',
            fontFamily: 'Inter, sans-serif', fontSize: 11, fontWeight: 600, letterSpacing: '0.12em', color: '#080808',
          }}>
            + NEW BOOKING
          </button>
          <a href="/desk" style={{
            background: 'transparent', border: '1px solid rgba(255,255,255,0.1)', padding: '9px',
            fontFamily: 'Inter, sans-serif', fontSize: 11, textAlign: 'center', textDecoration: 'none',
            letterSpacing: '0.12em', color: 'rgba(255,255,255,0.55)',
          }}>FRONT DESK →</a>
          <a href="/staff" style={{
            background: 'transparent', border: '1px solid rgba(255,255,255,0.1)', padding: '9px',
            fontFamily: 'Inter, sans-serif', fontSize: 11, textAlign: 'center', textDecoration: 'none',
            letterSpacing: '0.12em', color: 'rgba(255,255,255,0.55)',
          }}>STAFF →</a>
          <button onClick={handleLogout} style={{
            background: 'transparent', border: '1px solid rgba(255,255,255,0.1)', padding: '9px',
            cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11,
            letterSpacing: '0.12em', color: 'rgba(255,255,255,0.35)',
          }}>
            LOG OUT
          </button>
          <button onClick={handleLogoutAll} style={{ background: 'transparent', border: 'none', padding: '4px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.08em', color: 'rgba(255,255,255,0.3)', textDecoration: 'underline' }}>Sign out all devices</button>
        </div>
      </div>

      {/* ── MAIN CONTENT ─────────────────────────────────────────────────────── */}
      <div style={{ marginLeft: isMobile ? 0 : 220 }}>
        <AppleSecretBanner />
      <div style={{ maxWidth: view === 'calendar' ? '100%' : 1200, margin: '0 auto', padding: isMobile ? '70px 14px 0' : '40px 40px 0' }}>

        {/* Stats */}
        {view !== 'revenue' && (
        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(4, 1fr)', gap: 1, background: 'rgba(255,255,255,0.05)', marginBottom: isMobile ? 24 : 40 }}>
          {[
            { label: 'COLLECTED THIS MONTH', value: revLoaded ? money0(sqThisMonth) : '—' },
            { label: 'LAST MONTH',           value: revLoaded ? money0(sqLastMonth) : '—' },
            { label: sqYoyPct != null ? `THIS YEAR (${sqYoyPct >= 0 ? '+' : ''}${sqYoyPct.toFixed(0)}% YoY)` : 'THIS YEAR', value: revLoaded ? money0(sqThisYear) : '—' },
            { label: 'UPCOMING',             value: upcoming.length.toString() },
          ].map(s => (
            <div key={s.label} style={{ background: '#0d0d0d', padding: '24px 28px' }}>
              <div style={{ ...labelStyle, marginBottom: 10 }}>{s.label}</div>
              <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 36, color: '#fff', letterSpacing: '0.02em' }}>{s.value}</div>
            </div>
          ))}
        </div>
        )}

        {/* ── REVENUE ───────────────────────────────────────────────────── */}
        {view === 'revenue' && (() => {
          const yA = curY - 1, yB = curY
          const MN = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
          const arrA = Array.from({ length: 12 }, (_, m) => rev[ymKey(yA, m)]?.net || 0)
          const arrB = Array.from({ length: 12 }, (_, m) => rev[ymKey(yB, m)]?.net || 0)
          const hasA = Array.from({ length: 12 }, (_, m) => !!rev[ymKey(yA, m)])
          const hasB = Array.from({ length: 12 }, (_, m) => !!rev[ymKey(yB, m)])
          const cntB = Array.from({ length: 12 }, (_, m) => rev[ymKey(yB, m)]?.count || 0)
          const yearCount = cntB.reduce((s, n) => s + n, 0)
          const aov = yearCount ? sqThisYear / yearCount : 0
          const max = Math.max(1, ...arrA, ...arrB)
          // Bookings-by-set for the current year — the bookings table is the only
          // place set info lives. Booked value (not Square-collected), for set mix.
          const setMap: Record<string, { count: number; amount: number }> = {}
          for (const b of bookings) {
            if (b.status === 'cancelled') continue
            if (new Date(b.start_time).getFullYear() !== yB) continue
            const name = b.sets?.name || 'Unknown'
            const e = (setMap[name] ||= { count: 0, amount: 0 })
            e.count++; e.amount += b.total_amount || 0
          }
          const setStats = Object.entries(setMap)
            .map(([name, v]) => ({ name, count: v.count, amount: v.amount }))
            .sort((a, b) => b.amount - a.amount)
          const setMax = Math.max(1, ...setStats.map(s => s.amount))
          // chart geometry
          const W = 720, baseY = 224, topY = 12, gw = 56, x0 = 34, barW = 22
          const h = (v: number) => (v / max) * (baseY - topY)
          const kpi = (label: string, value: string, sub?: string, subColor?: string) => (
            <div style={{ background: '#0d0d0d', padding: '20px 22px' }}>
              <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 10, fontWeight: 600, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.4)', marginBottom: 8 }}>{label}</div>
              <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 34, color: '#fff', letterSpacing: '0.02em' }}>{value}</div>
              {sub && <div style={{ fontSize: 11, marginTop: 4, color: subColor || 'rgba(255,255,255,0.4)' }}>{sub}</div>}
            </div>
          )
          return (
            <div style={{ marginBottom: 40 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 6 }}>
                <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 28, letterSpacing: '0.05em' }}>REVENUE</div>
                <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)' }}>Collected via Square · net of refunds</div>
              </div>

              {!revLoaded ? (
                <div style={{ padding: 60, textAlign: 'center', color: 'rgba(255,255,255,0.4)', fontSize: 13 }}>Loading from Square…</div>
              ) : (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(4, 1fr)', gap: 1, background: 'rgba(255,255,255,0.05)', marginBottom: 28 }}>
                    {kpi('COLLECTED THIS MONTH', money0(sqThisMonth))}
                    {kpi('LAST MONTH', money0(sqLastMonth))}
                    {kpi(`THIS YEAR (${yB})`, money0(sqThisYear),
                      sqYoyPct != null ? `${sqYoyPct >= 0 ? '▲' : '▼'} ${Math.abs(sqYoyPct).toFixed(0)}% vs ${yA} (same period)` : undefined,
                      sqYoyPct == null ? undefined : sqYoyPct >= 0 ? '#5cc98a' : '#e07a7a')}
                    {kpi('AVG / BOOKING', money0(aov), `${yearCount} bookings ${yB}`)}
                  </div>

                  {/* Monthly bar chart */}
                  <div style={{ background: '#0d0d0d', border: '1px solid rgba(255,255,255,0.06)', padding: '18px 16px 10px', marginBottom: 24 }}>
                    <div style={{ display: 'flex', gap: 16, marginBottom: 8, paddingLeft: 6 }}>
                      <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.5)' }}><span style={{ display: 'inline-block', width: 10, height: 10, background: 'rgba(255,255,255,0.3)', marginRight: 5, verticalAlign: 'middle' }} />{yA}</span>
                      <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.5)' }}><span style={{ display: 'inline-block', width: 10, height: 10, background: '#d4a843', marginRight: 5, verticalAlign: 'middle' }} />{yB}</span>
                    </div>
                    <svg viewBox={`0 0 ${W} 250`} style={{ width: '100%', height: 'auto' }}>
                      {[0.25, 0.5, 0.75, 1].map(f => (
                        <g key={f}>
                          <line x1={x0} x2={W - 10} y1={baseY - f * (baseY - topY)} y2={baseY - f * (baseY - topY)} stroke="rgba(255,255,255,0.06)" />
                          <text x={2} y={baseY - f * (baseY - topY) + 3} fill="rgba(255,255,255,0.3)" fontSize="8">${Math.round(max * f / 1000)}k</text>
                        </g>
                      ))}
                      <line x1={x0} x2={W - 10} y1={baseY} y2={baseY} stroke="rgba(255,255,255,0.15)" />
                      {MN.map((mn, m) => {
                        const gx = x0 + m * gw
                        return (
                          <g key={mn}>
                            {hasA[m] && <rect x={gx + 3} y={baseY - h(arrA[m])} width={barW} height={h(arrA[m])} fill="rgba(255,255,255,0.3)" rx={2}><title>{`${mn} ${yA}: ${money0(arrA[m])}`}</title></rect>}
                            {hasB[m] && <rect x={gx + 3 + barW + 3} y={baseY - h(arrB[m])} width={barW} height={h(arrB[m])} fill="#d4a843" rx={2}><title>{`${mn} ${yB}: ${money0(arrB[m])}`}</title></rect>}
                            <text x={gx + 3 + barW + 3} y={baseY + 14} fill="rgba(255,255,255,0.4)" fontSize="9" textAnchor="middle">{mn}</text>
                          </g>
                        )
                      })}
                    </svg>
                  </div>

                  {/* Month-by-month table */}
                  <div style={{ background: '#0d0d0d', border: '1px solid rgba(255,255,255,0.06)', overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                      <thead>
                        <tr style={{ color: 'rgba(255,255,255,0.4)', fontSize: 10, letterSpacing: '0.1em' }}>
                          <th style={{ textAlign: 'left', padding: '10px 14px', fontWeight: 600 }}>MONTH</th>
                          <th style={{ textAlign: 'right', padding: '10px 14px', fontWeight: 600 }}>{yA}</th>
                          <th style={{ textAlign: 'right', padding: '10px 14px', fontWeight: 600 }}>{yB}</th>
                          <th style={{ textAlign: 'right', padding: '10px 14px', fontWeight: 600 }}>YOY</th>
                        </tr>
                      </thead>
                      <tbody>
                        {MN.map((mn, m) => {
                          if (!hasA[m] && !hasB[m]) return null
                          const partial = (m === curM)
                          let yoy = '—'; let yc = 'rgba(255,255,255,0.3)'
                          if (hasA[m] && hasB[m] && arrA[m] > 0) {
                            const p = (arrB[m] - arrA[m]) / arrA[m] * 100
                            yoy = `${p >= 0 ? '+' : ''}${p.toFixed(0)}%`; yc = p >= 0 ? '#5cc98a' : '#e07a7a'
                          }
                          return (
                            <tr key={mn} style={{ borderTop: '1px solid rgba(255,255,255,0.05)', color: partial ? 'rgba(255,255,255,0.55)' : '#fff' }}>
                              <td style={{ padding: '9px 14px' }}>{mn}{partial ? ' *' : ''}</td>
                              <td style={{ padding: '9px 14px', textAlign: 'right' }}>{hasA[m] ? money0(arrA[m]) : '—'}</td>
                              <td style={{ padding: '9px 14px', textAlign: 'right' }}>{hasB[m] ? money0(arrB[m]) : '—'}</td>
                              <td style={{ padding: '9px 14px', textAlign: 'right', color: yc, fontWeight: 600 }}>{yoy}</td>
                            </tr>
                          )
                        })}
                        <tr style={{ borderTop: '2px solid rgba(255,255,255,0.15)', fontWeight: 700 }}>
                          <td style={{ padding: '11px 14px' }}>{`Jan–${MN[curM]} ${yB}`}</td>
                          <td style={{ padding: '11px 14px', textAlign: 'right' }}>{money0(sqLastYearSame)}</td>
                          <td style={{ padding: '11px 14px', textAlign: 'right' }}>{money0(sqThisYear)}</td>
                          <td style={{ padding: '11px 14px', textAlign: 'right', color: sqYoyPct != null && sqYoyPct >= 0 ? '#5cc98a' : '#e07a7a' }}>{sqYoyPct != null ? `${sqYoyPct >= 0 ? '+' : ''}${sqYoyPct.toFixed(1)}%` : '—'}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', marginTop: 12, lineHeight: 1.5 }}>
                    * current month is still in progress. Figures are money collected through Square, net of refunds — they match your Square dashboard. Updates within ~10 min of a new payment.
                  </div>

                  {/* Bookings by set */}
                  <div style={{ marginTop: 30 }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                      <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 22, letterSpacing: '0.05em' }}>BOOKINGS BY SET · {yB}</div>
                      <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)' }}>from your booking calendar</div>
                    </div>
                    <div style={{ background: '#0d0d0d', border: '1px solid rgba(255,255,255,0.06)' }}>
                      {setStats.length === 0 ? (
                        <div style={{ padding: 24, textAlign: 'center', color: 'rgba(255,255,255,0.4)', fontSize: 13 }}>No bookings yet this year.</div>
                      ) : setStats.map(s => (
                        <div key={s.name} style={{ padding: '11px 16px', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
                            <span style={{ color: '#fff' }}>{s.name}</span>
                            <span style={{ color: 'rgba(255,255,255,0.6)' }}>{money0(s.amount)} · {s.count} booking{s.count !== 1 ? 's' : ''}</span>
                          </div>
                          <div style={{ height: 6, background: 'rgba(255,255,255,0.06)', borderRadius: 3, overflow: 'hidden' }}>
                            <div style={{ width: `${(s.amount / setMax) * 100}%`, height: '100%', background: '#d4a843' }} />
                          </div>
                        </div>
                      ))}
                    </div>
                    <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', marginTop: 10, lineHeight: 1.5 }}>
                      Booked value from your calendar (not Square-collected), so it won't match the totals above to the dollar — use it for which sets get booked and how they stack up.
                    </div>
                  </div>
                </>
              )}
            </div>
          )
        })()}

        {/* ── RESCHEDULE REQUESTS (shown on every view when pending) ───────── */}
        {(rrReqs.length > 0 || rrNote) && (
          <div style={{ marginBottom: 32, border: '1px solid rgba(212,168,67,0.35)', background: 'rgba(212,168,67,0.06)' }}>
            <div style={{ padding: '12px 18px', fontFamily: 'Inter', fontSize: 11, fontWeight: 600, letterSpacing: '0.15em', color: '#e6c07a' }}>
              🔁 RESCHEDULE REQUESTS ({rrReqs.length})
            </div>
            {rrNote && (
              <div onClick={() => setRrNote(null)}
                style={{ padding: '10px 18px', fontSize: 13, color: rrNote.startsWith('⚠') ? '#ff8080' : 'rgba(255,255,255,0.75)', borderTop: '1px solid rgba(255,255,255,0.06)', cursor: 'pointer', lineHeight: 1.5 }}>
                {rrNote}
              </div>
            )}
            {rrReqs.map(r => (
              <div key={r.id} style={{ padding: '14px 18px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                <div style={{ flex: 1, minWidth: 200 }}>
                  <div style={{ fontSize: 14, fontWeight: 600, color: '#fff' }}>{r.customer_name || r.customer_email} <span style={{ marginLeft: 6, fontSize: 9, fontWeight: 800, letterSpacing: '0.08em', color: '#080808', background: '#d4a843', padding: '1px 5px' }}>PLUS</span></div>
                  <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.5)', marginTop: 2 }}>
                    {r.set_name ? `${r.set_name} · ` : ''}{r.when_old} → <span style={{ color: '#e6c07a' }}>{r.when_new}</span>
                  </div>
                </div>
                <button disabled={rrBusy === r.token} onClick={() => resolveRr(r.token, 'approve')}
                  style={{ background: '#d4a843', border: 'none', color: '#080808', padding: '8px 14px', cursor: 'pointer', fontSize: 10, fontWeight: 700, letterSpacing: '0.1em' }}>
                  {rrBusy === r.token ? 'WORKING…' : 'APPROVE MOVE'}
                </button>
                <select disabled={rrBusy === r.token} defaultValue=""
                  onChange={e => { if (e.target.value) resolveRr(r.token, 'decline', e.target.value) }}
                  style={{ background: '#0d0d0d', border: '1px solid rgba(255,100,100,0.35)', color: '#ff6b6b', colorScheme: 'dark', padding: '8px 10px', cursor: 'pointer', fontSize: 10, letterSpacing: '0.08em' }}>
                  <option value="" style={{ background: '#0d0d0d', color: '#ff6b6b' }}>DECLINE…</option>
                  <option value="unavailable" style={{ background: '#0d0d0d', color: '#fff' }}>Can’t be there then</option>
                  <option value="booked" style={{ background: '#0d0d0d', color: '#fff' }}>Already committed then</option>
                  <option value="other" style={{ background: '#0d0d0d', color: '#fff' }}>No reason given</option>
                </select>
              </div>
            ))}
          </div>
        )}

        {/* ── SHORT-NOTICE REQUESTS (shown on every view when pending) ──────── */}
        {(shortReqs.length > 0 || shortReqNote) && (
          <div style={{ marginBottom: 32, border: '1px solid rgba(212,168,67,0.35)', background: 'rgba(212,168,67,0.06)' }}>
            <div style={{ padding: '12px 18px', fontFamily: 'Inter', fontSize: 11, fontWeight: 600, letterSpacing: '0.15em', color: '#e6c07a' }}>
              🔔 SHORT-NOTICE BOOKING REQUESTS ({shortReqs.length})
            </div>
            {shortReqNote && (
              <div onClick={() => setShortReqNote(null)}
                style={{ padding: '10px 18px', fontSize: 13, color: shortReqNote.startsWith('⚠') ? '#ff8080' : 'rgba(255,255,255,0.75)', borderTop: '1px solid rgba(255,255,255,0.06)', cursor: 'pointer', lineHeight: 1.5 }}>
                {shortReqNote}
              </div>
            )}
            {shortReqs.map(r => (
              <div key={r.id} style={{ padding: '14px 18px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                <div style={{ flex: 1, minWidth: 200 }}>
                  <div style={{ fontSize: 14, fontWeight: 600, color: '#fff' }}>{r.customer_name} <span style={{ fontWeight: 400, color: 'rgba(255,255,255,0.35)', fontSize: 12 }}>{r.customer_email}</span>{(r as any).reason === 'probation' && <span style={{ marginLeft: 8, fontSize: 9, fontWeight: 700, letterSpacing: '0.1em', color: '#fb923c', border: '1px solid #fb923c', padding: '1px 5px' }}>PROBATION · APPROVE &amp; CHARGE</span>}</div>
                  <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.5)', marginTop: 2 }}>
                    {r.desired_set_name ? `${r.desired_set_name} · ` : ''}{r.desired_date ? `${r.desired_date}${r.desired_start != null ? ' · ' + fmt12(Number(r.desired_start)) : ''}` : 'Any near-term slot'}{r.desired_hours ? ` · ${r.desired_hours} hr` : ''}{r.quoted_cents != null ? ` · $${(r.quoted_cents / 100).toFixed(2)}${r.square_card_id ? ' (card on file)' : ' (no card — link)'}` : ''}{r.note ? ` · “${r.note}”` : ''}
                  </div>
                </div>
                {/* ⚠️ When the request carries an agreed price, CHARGING is the
                    primary action — the customer already consented to it. Offering
                    only "allow them to book" here silently drops the money side. */}
                {r.quoted_cents != null && (
                  <button disabled={shortReqBusy === r.approve_token} onClick={() => resolveShortReq(r.approve_token, 'approve_charge')}
                    style={{ background: '#d4a843', border: 'none', color: '#080808', padding: '8px 14px', cursor: 'pointer', fontSize: 10, fontWeight: 700, letterSpacing: '0.1em' }}>
                    {shortReqBusy === r.approve_token ? 'WORKING…' : (r.square_card_id ? `APPROVE & CHARGE $${(r.quoted_cents / 100).toFixed(2)}` : `APPROVE — SEND $${(r.quoted_cents / 100).toFixed(2)} LINK`)}
                  </button>
                )}
                <button disabled={shortReqBusy === r.approve_token} onClick={() => resolveShortReq(r.approve_token, 'approve_1h')}
                  style={r.quoted_cents != null
                    ? { background: 'transparent', border: '1px solid rgba(212,168,67,0.5)', color: '#d4a843', padding: '8px 12px', cursor: 'pointer', fontSize: 10, letterSpacing: '0.08em' }
                    : { background: '#d4a843', border: 'none', color: '#080808', padding: '8px 14px', cursor: 'pointer', fontSize: 10, fontWeight: 700, letterSpacing: '0.1em' }}>
                  {r.quoted_cents != null ? 'NO CHARGE' : 'ALLOW 1 HR'}
                </button>
                <input type="date" value={shortReqUntil[r.id] ?? ''} onChange={e => setShortReqUntil(m => ({ ...m, [r.id]: e.target.value }))}
                  style={{ background: '#0d0d0d', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', fontSize: 12, padding: '6px 8px' }} />
                <button disabled={shortReqBusy === r.approve_token} onClick={() => shortReqUntil[r.id] ? resolveShortReq(r.approve_token, 'approve_until', shortReqUntil[r.id]) : alert('Pick a date first')}
                  style={{ background: 'transparent', border: '1px solid rgba(212,168,67,0.5)', color: '#d4a843', padding: '8px 12px', cursor: 'pointer', fontSize: 10, letterSpacing: '0.08em' }}>UNTIL</button>
                {/* ⚠️ Declining TEXTS the customer now. The reason rides along so
                    they aren't left guessing — this banner is the second approval
                    surface and has to carry the same behaviour as the token page. */}
                <select disabled={shortReqBusy === r.approve_token}
                  defaultValue=""
                  onChange={e => { if (e.target.value) resolveShortReq(r.approve_token, 'deny', undefined, e.target.value) }}
                  style={{ background: '#0d0d0d', border: '1px solid rgba(255,100,100,0.35)', color: '#ff6b6b', colorScheme: 'dark', padding: '8px 10px', cursor: 'pointer', fontSize: 10, letterSpacing: '0.08em' }}>
                  <option value=""  style={{ background: '#0d0d0d', color: '#ff6b6b' }}>DENY…</option>
                  <option value="booked" style={{ background: '#0d0d0d', color: '#fff' }}>Already booked then</option>
                  <option value="closed" style={{ background: '#0d0d0d', color: '#fff' }}>Not open then</option>
                  <option value="notice" style={{ background: '#0d0d0d', color: '#fff' }}>Too short notice</option>
                  <option value="other"  style={{ background: '#0d0d0d', color: '#fff' }}>No reason given</option>
                </select>
              </div>
            ))}
          </div>
        )}

        {/* ── SHORT-NOTICE HISTORY (collapsed; the banner only shows pending) ── */}
        <div style={{ marginBottom: 32 }}>
          <button
            onClick={() => { setShowHist(v => !v); if (!shortHist) fetchShortHist() }}
            style={{ background: 'transparent', border: '1px solid rgba(255,255,255,0.12)', color: 'rgba(255,255,255,0.5)', padding: '8px 14px', cursor: 'pointer', fontFamily: 'Inter', fontSize: 10, letterSpacing: '0.14em' }}>
            {showHist ? 'HIDE' : 'PAST SHORT-NOTICE REQUESTS'}
          </button>
          {showHist && (
            <div style={{ marginTop: 12, border: '1px solid rgba(255,255,255,0.08)' }}>
              {shortHist === null && (
                <div style={{ padding: '14px 18px', fontSize: 12, color: 'rgba(255,255,255,0.3)', letterSpacing: '0.1em' }}>LOADING…</div>
              )}
              {shortHist?.length === 0 && (
                <div style={{ padding: '14px 18px', fontSize: 13, color: 'rgba(255,255,255,0.4)' }}>Nothing yet — resolved requests will collect here.</div>
              )}
              {shortHist?.map((h: any) => (
                <div key={h.id} style={{ padding: '12px 18px', borderTop: '1px solid rgba(255,255,255,0.06)', display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <div style={{ fontSize: 13, color: '#fff' }}>{h.customer_name} <span style={{ color: 'rgba(255,255,255,0.3)', fontSize: 11 }}>{h.customer_email}</span></div>
                    <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.45)', marginTop: 2 }}>
                      {h.desired_set_name ? `${h.desired_set_name} · ` : ''}{h.desired_date}{h.desired_start != null ? ` · ${fmt12(Number(h.desired_start))}` : ''}{h.desired_hours ? ` · ${h.desired_hours} hr` : ''}{h.quoted_cents != null ? ` · $${(h.quoted_cents / 100).toFixed(2)}` : ''}
                    </div>
                  </div>
                  <span style={{
                    fontSize: 10, letterSpacing: '0.1em', padding: '4px 10px', whiteSpace: 'nowrap',
                    border: '1px solid ' + (h.outcome === 'booked' ? 'rgba(107,255,170,0.4)' : h.outcome === 'denied' ? 'rgba(255,100,100,0.4)' : 'rgba(212,168,67,0.4)'),
                    color: h.outcome === 'booked' ? '#6bffaa' : h.outcome === 'denied' ? '#ff6b6b' : '#d4a843',
                  }}>
                    {h.outcome === 'booked' ? 'BOOKED & PAID' : h.outcome === 'denied' ? 'DECLINED' : 'OPENED, NOT CHARGED'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* ── LIST VIEW ─────────────────────────────────────────────────────── */}
        {view === 'list' && (
          <>
            <div style={{ display: 'flex', borderBottom: '1px solid rgba(255,255,255,0.08)', marginBottom: 32 }}>
              {(['upcoming', 'past', 'all'] as const).map(t => (
                <button key={t} onClick={() => setTab(t)} style={{
                  background: 'transparent', border: 'none',
                  borderBottom: tab === t ? '2px solid #fff' : '2px solid transparent',
                  padding: '12px 24px', cursor: 'pointer', fontFamily: 'Inter, sans-serif',
                  fontSize: 11, fontWeight: 500, letterSpacing: '0.15em',
                  color: tab === t ? '#fff' : 'rgba(255,255,255,0.35)', marginBottom: -1,
                }}>
                  {t.toUpperCase()} ({t === 'upcoming' ? upcoming.length : t === 'past' ? past.length : bookings.length})
                </button>
              ))}
            </div>

            {loading ? (
              <div style={{ ...labelStyle, textAlign: 'center', padding: 60 }}>LOADING...</div>
            ) : displayed.length === 0 ? (
              <div style={{ ...labelStyle, textAlign: 'center', padding: 60 }}>NO BOOKINGS</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 1, paddingBottom: 60 }}>
                {displayed.map(b => {
                  const isOpen      = expanded === b.id
                  const isCancelled = b.status === 'cancelled'
                  const over        = overrunMinutes(b)
                  return (
                    <div key={b.id} style={{ background: '#0d0d0d', border: '1px solid rgba(255,255,255,0.06)' }}>
                      <div onClick={() => setExpanded(isOpen ? null : b.id)}
                        style={{ padding: '20px 24px', cursor: 'pointer', display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '2fr 1.5fr 1fr 1fr 100px', alignItems: isMobile ? 'start' : 'center', gap: isMobile ? 5 : 16, opacity: isCancelled ? 0.4 : 1 }}>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                            <span style={{ fontSize: 14, color: '#fff', fontWeight: 500 }}>{b.customers?.name || '—'}</span>
                            {b.customers?.banned && (
                              <span title="BANNED" style={{ fontSize: 9, fontWeight: 700, letterSpacing: '0.1em', color: '#ef4444', background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.4)', padding: '2px 6px' }}>BANNED</span>
                            )}
                            <VisitChip b={b} />
                            {!b.customers?.banned && b.customers?.status === 'warning' && (
                              <span title="WARNING" style={{ fontSize: 9, fontWeight: 700, letterSpacing: '0.1em', color: '#f97316', background: 'rgba(249,115,22,0.12)', border: '1px solid rgba(249,115,22,0.4)', padding: '2px 6px' }}>⚠ WARNING</span>
                            )}
                            {over > 0 && (
                              <span
                                title={b.checked_out_at ? 'Checked out past the booked end time' : 'Still in the room past the booked end time'}
                                style={{ fontSize: 9, fontWeight: 700, letterSpacing: '0.1em', color: '#ffb066', background: 'rgba(255,176,102,0.12)', border: '1px solid rgba(255,176,102,0.45)', padding: '2px 6px' }}>
                                {over >= 60 ? `RAN ${Math.floor(over / 60)}H ${over % 60}M OVER` : `RAN ${over} MIN OVER`}
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)' }}>{b.customers?.email}</div>
                        </div>
                        <div>
                          <div style={{ fontSize: 13, color: '#fff', marginBottom: 4 }}>{b.sets?.name || 'Full Studio Takeover'}</div>
                          <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)' }}>{fmtDate(b.start_time)}</div>
                          {/* Gear on the COLLAPSED row — the whole point is not having to
                              open every booking to find out something needs pulling. */}
                          {gearSummary(b) && (
                            <div style={{ fontSize: 11, color: '#e6c07a', marginTop: 4 }}>GEAR · {gearSummary(b)}</div>
                          )}
                        </div>
                        <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.6)' }}>
                          {fmtTime(b.start_time)} – {fmtTime(b.end_time)}
                        </div>
                        <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 20, color: '#fff' }}>
                          {moneyLabel(b)}
                        </div>
                        <div style={{
                          fontSize: 10, fontWeight: 500, letterSpacing: '0.12em', textAlign: 'center', padding: '4px 10px',
                          color: isCancelled ? '#ff6b6b' : b.status === 'confirmed' ? '#4ade80' : 'rgba(255,255,255,0.4)',
                          border: `1px solid ${isCancelled ? 'rgba(255,100,100,0.3)' : b.status === 'confirmed' ? 'rgba(74,222,128,0.3)' : 'rgba(255,255,255,0.1)'}`,
                        }}>
                          {b.status.toUpperCase()}
                        </div>
                      </div>
                      {isOpen && (
                        <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)', padding: '20px 24px', display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 32 }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                            <Detail label="PARTY"  value={b.guest_count != null ? `${b.guest_count} ${b.guest_count === 1 ? 'person' : 'people'}${b.guest_fee_amount ? ` (+$${Number(b.guest_fee_amount).toFixed(0)} guest fee)` : ''}` : '—'} />
                            <Detail label="CHECK-IN" value={
                              b.checked_out_at && b.checked_in_at ? `Arrived ${fmtTime(b.checked_in_at)} · Left ${fmtTime(b.checked_out_at)}`
                              : b.checked_in_at ? `Arrived ${fmtTime(b.checked_in_at)}${b.arrived_guest_count ? ` · ${b.arrived_guest_count} here${b.guest_count && b.arrived_guest_count > b.guest_count ? ' ⚠️ over' : ''}` : ''}`
                              : 'Not checked in'
                            } />
                            {!isCancelled && (
                              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                {!b.checked_in_at && (
                                  <button onClick={() => setCheckStatus(b, { checked_in_at: new Date().toISOString() })}
                                    style={{ background: 'transparent', border: '1px solid rgba(74,222,128,0.4)', color: '#4ade80', padding: '5px 12px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.1em' }}>MARK ARRIVED</button>
                                )}
                                {b.checked_in_at && !b.checked_out_at && (
                                  <button onClick={() => setCheckStatus(b, { checked_out_at: new Date().toISOString() })}
                                    style={{ background: 'transparent', border: '1px solid rgba(255,255,255,0.25)', color: 'rgba(255,255,255,0.7)', padding: '5px 12px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.1em' }}>MARK LEFT</button>
                                )}
                                {(b.checked_in_at || b.checked_out_at) && (
                                  <button onClick={() => setCheckStatus(b, { checked_in_at: null, checked_out_at: null })}
                                    style={{ background: 'transparent', border: 'none', color: 'rgba(255,255,255,0.3)', padding: '5px 6px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.1em' }}>RESET</button>
                                )}
                                {over > 0 && b.sets?.name && (
                                  <button onClick={() => setOvertimeFor(b)}
                                    style={{ background: 'rgba(255,176,102,0.12)', border: '1px solid rgba(255,176,102,0.45)', color: '#ffb066', padding: '5px 12px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.1em' }}>CHARGE OVERTIME</button>
                                )}
                              </div>
                            )}
                            <Detail label="PHONE"  value={b.customers?.phone || '—'} />
                            <Detail label="SOURCE" value={b.source || '—'} />
                            {b.notes && <Detail label="NOTES" value={b.notes} />}
                            {(b.booking_add_ons?.length ?? 0) > 0 && (
                              <Detail label="GEAR TO PREP" value={b.booking_add_ons!.map(a => `${addOnName(a)}${a.quantity > 1 ? ` ×${a.quantity}` : ''}${a.payer_name ? (a.paid === false ? ` (UNPAID, ${a.payer_name.split(' ')[0]} paying)` : ` (paid by ${a.payer_name.split(' ')[0]})`) : a.paid === false ? ' (UNPAID)' : ''}`).join(', ')} />
                            )}
                            {/* An UNPAID line means a payment link is still live and payable —
                                Square links never expire. Give it a way to die. */}
                            {b.booking_add_ons?.filter(a => a.paid === false && a.id).map(a => (
                              <div key={a.id} style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8, flexWrap: 'wrap' }}>
                                <span style={{ fontSize: 11, color: '#ffb066', letterSpacing: '0.05em' }}>
                                  UNPAID LINK · {addOnName(a)} · ${(Number(a.rate) * Number(a.quantity || 1)).toFixed(2)}
                                </span>
                                <button
                                  onClick={e => { e.stopPropagation(); handleCancelLink(b.id, a.id!, addOnName(a)) }}
                                  disabled={cancellingLink === a.id}
                                  style={{ background: 'transparent', border: '1px solid rgba(255,176,102,0.5)', color: '#ffb066', padding: '4px 10px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.1em' }}>
                                  {cancellingLink === a.id ? 'CANCELLING…' : 'CANCEL LINK'}
                                </button>
                              </div>
                            ))}
                            {b.square_payment_id && <Detail label="SQUARE PAYMENT ID" value={b.square_payment_id} mono />}
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 12 }}>
                            {!isCancelled && (
                              <div style={{ display: 'flex', gap: 8 }}>
                                <button onClick={() => openEdit(b)}
                                  style={{ background: '#fff', border: 'none', padding: '10px 20px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.12em', color: '#080808', fontWeight: 600 }}>
                                  EDIT
                                </button>
                                <button onClick={() => handleCancel(b.id)} disabled={cancelling === b.id}
                                  style={{ background: 'transparent', border: '1px solid rgba(255,100,100,0.4)', padding: '10px 20px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.12em', color: '#ff6b6b' }}>
                                  {cancelling === b.id ? 'CANCELLING...' : 'CANCEL'}
                                </button>
                              </div>
                            )}

                            {/* Guest overage — charge the card on file for extra guests on the day */}
                            {!isCancelled && (
                              overageFor === b.id ? (
                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6, background: 'rgba(249,115,22,0.06)', border: '1px solid rgba(249,115,22,0.25)', padding: '10px 12px' }}>
                                  {!b.square_card_on_file_id ? (
                                    <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 11, color: 'rgba(255,255,255,0.5)' }}>No card on file — can’t auto-charge.</div>
                                  ) : (
                                    <>
                                      {/* Headcount is declared ONCE for the whole booking, but a
                                          group can be 3 people for three hours and 8 for one. FEE
                                          bills only the hours they were actually over; PENALTY is
                                          the flat punitive rate and flags the customer. */}
                                      <div style={{ display: 'flex', gap: 4 }}>
                                        {([['fee', 'EXTRA GUESTS'], ['penalty', 'UNDECLARED']] as const).map(([m, label]) => (
                                          <button key={m} onClick={() => setOverageMode(m)}
                                            style={{ background: overageMode === m ? 'rgba(249,115,22,0.85)' : 'transparent', border: '1px solid rgba(249,115,22,0.4)', color: overageMode === m ? '#080808' : '#f97316', padding: '5px 10px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.08em', fontWeight: overageMode === m ? 600 : 400 }}>
                                            {label}
                                          </button>
                                        ))}
                                      </div>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <span style={{ fontFamily: 'Inter, sans-serif', fontSize: 11, color: 'rgba(255,255,255,0.5)', letterSpacing: '0.08em' }}>PEOPLE OVER</span>
                                        <input type="number" min={1} value={overageCount}
                                          onChange={e => setOverageCount(Math.max(1, parseInt(e.target.value) || 1))}
                                          style={{ width: 56, background: '#0d0d0d', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', padding: '6px 8px', fontFamily: 'Inter, sans-serif', fontSize: 12 }} />
                                      </div>
                                      {overageMode === 'fee' && (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                          <span style={{ fontFamily: 'Inter, sans-serif', fontSize: 11, color: 'rgba(255,255,255,0.5)', letterSpacing: '0.08em' }}>FOR HOW LONG</span>
                                          <input type="number" min={0.5} step={0.5} value={overageHours}
                                            onChange={e => setOverageHours(Math.max(0.5, parseFloat(e.target.value) || 0.5))}
                                            style={{ width: 62, background: '#0d0d0d', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', padding: '6px 8px', fontFamily: 'Inter, sans-serif', fontSize: 12 }} />
                                          <span style={{ fontFamily: 'Inter, sans-serif', fontSize: 11, color: 'rgba(255,255,255,0.35)' }}>hrs</span>
                                        </div>
                                      )}
                                      <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 10, color: 'rgba(255,255,255,0.4)', textAlign: 'right', lineHeight: 1.5, maxWidth: 240 }}>
                                        {overageMode === 'fee'
                                          ? `${overageCount} × $${perPersonFee}/hr × ${overageHours}hr — the same rate checkout charges. No flag.`
                                          : `${overageCount} × $${guestPenalty} flat, whole booking. Writes a WARNING that follows the customer.`}
                                      </div>
                                      <button onClick={() => chargeOverage(b)} disabled={overageBusy}
                                        style={{ background: 'rgba(249,115,22,0.85)', border: 'none', padding: '8px 16px', cursor: overageBusy ? 'wait' : 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.1em', color: '#080808', fontWeight: 600 }}>
                                        {overageBusy ? 'CHARGING…' : `CHARGE $${overageAmount(overageMode, overageCount, overageHours).toFixed(2)}${overageMode === 'penalty' ? ' + FLAG' : ''}`}
                                      </button>
                                    </>
                                  )}
                                  {overageMsg && <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 11, color: overageMsg.startsWith('Charged') ? '#4ade80' : '#ff6b6b' }}>{overageMsg}</div>}
                                  <button onClick={() => { setOverageFor(null); setOverageMsg(null); setOverageCount(1) }}
                                    style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.4)' }}>
                                    CLOSE
                                  </button>
                                </div>
                              ) : (
                                <button onClick={() => { setOverageFor(b.id); setOverageCount(1); setOverageMsg(null) }}
                                  style={{ background: 'transparent', border: '1px solid rgba(249,115,22,0.4)', padding: '8px 16px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.1em', color: '#f97316' }}>
                                  CHARGE GUEST OVERAGE
                                </button>
                              )
                            )}

                            {/* Cleaning fee — discretionary post-booking charge to the card on file */}
                            {!isCancelled && (() => {
                              const isBuyout = !b.sets
                              const def = isBuyout ? cleanFeeStudio : cleanFeeSet
                              const pending = isBuyout && !!b.checked_out_at && !b.cleaning_status
                              if (b.cleaning_status === 'charged') return <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', letterSpacing: '0.08em' }}>🧹 Cleaning fee charged</div>
                              if (b.cleaning_status === 'waived')  return <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', letterSpacing: '0.08em' }}>🧹 Marked clean — no fee</div>
                              if (cleanFor === b.id) {
                                return (
                                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6, background: 'rgba(96,165,250,0.06)', border: '1px solid rgba(96,165,250,0.25)', padding: '10px 12px' }}>
                                    {!b.square_card_on_file_id ? (
                                      <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 11, color: 'rgba(255,255,255,0.5)' }}>No card on file — can’t auto-charge.</div>
                                    ) : (
                                      <>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                          <span style={{ fontFamily: 'Inter, sans-serif', fontSize: 11, color: 'rgba(255,255,255,0.5)', letterSpacing: '0.08em' }}>CLEANING FEE $</span>
                                          <input type="number" min={1} value={cleanAmount} onChange={e => setCleanAmount(e.target.value)}
                                            style={{ width: 72, background: '#0d0d0d', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', padding: '6px 8px', fontFamily: 'Inter, sans-serif', fontSize: 12 }} />
                                        </div>
                                        <button onClick={() => chargeCleaning(b)} disabled={cleanBusy}
                                          style={{ background: 'rgba(96,165,250,0.9)', border: 'none', padding: '8px 16px', cursor: cleanBusy ? 'wait' : 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.1em', color: '#080808', fontWeight: 600 }}>
                                          {cleanBusy ? 'CHARGING…' : `CHARGE $${(Number(cleanAmount) || 0).toFixed(0)}`}
                                        </button>
                                      </>
                                    )}
                                    {cleanMsg && <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 11, color: cleanMsg.startsWith('Charged') ? '#4ade80' : '#ff6b6b' }}>{cleanMsg}</div>}
                                    <button onClick={() => { setCleanFor(null); setCleanMsg(null); setCleanAmount('') }}
                                      style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.4)' }}>CLOSE</button>
                                  </div>
                                )
                              }
                              return (
                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6, ...(pending ? { background: 'rgba(96,165,250,0.06)', border: '1px solid rgba(96,165,250,0.3)', padding: '10px 12px' } : {}) }}>
                                  {pending && <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.1em', color: '#60a5fa' }}>⚠ CLEANING REVIEW PENDING</div>}
                                  <div style={{ display: 'flex', gap: 8 }}>
                                    <button onClick={() => { setCleanFor(b.id); setCleanAmount(String(def)); setCleanMsg(null) }}
                                      style={{ background: 'transparent', border: '1px solid rgba(96,165,250,0.4)', padding: '8px 16px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.1em', color: '#60a5fa' }}>
                                      CHARGE CLEANING FEE
                                    </button>
                                    {pending && (
                                      <button onClick={() => markClean(b)}
                                        style={{ background: 'transparent', border: '1px solid rgba(255,255,255,0.2)', padding: '8px 16px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.6)' }}>
                                        MARK CLEAN
                                      </button>
                                    )}
                                  </div>
                                </div>
                              )
                            })()}
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </>
        )}

        {/* CALENDAR VIEW */}
        {view === 'calendar' && (
          <div style={{ paddingBottom: 60 }}>
            {/* Mode toggle */}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 16 }}>
              {([['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['agenda', 'Agenda']] as const).map(([m, label]) => (
                <button key={m} onClick={() => setCalMode(m)} style={{
                  border: '1px solid rgba(255,255,255,0.15)', padding: '7px 15px', cursor: 'pointer',
                  fontFamily: 'Inter, sans-serif', fontSize: 12, fontWeight: 600, letterSpacing: '0.06em',
                  background: calMode === m ? '#fff' : 'transparent', color: calMode === m ? '#080808' : 'rgba(255,255,255,0.6)',
                }}>{label}</button>
              ))}
              <div style={{ flex: 1 }} />
              <a href="/admin/closures" style={{ alignSelf: 'center', fontSize: 12, color: 'rgba(255,255,255,0.45)', textDecoration: 'none', letterSpacing: '0.04em', marginRight: 6 }}>Manage holidays</a>
              <button onClick={() => setBlockPrefill({ date: calDate < todayStr() ? todayStr() : calDate })} title="Close the studio or certain sets for a day or a few hours" style={{
                border: '1px solid rgba(255,255,255,0.25)', padding: '7px 14px', cursor: 'pointer', background: CLOSED_BG,
                fontFamily: 'Inter, sans-serif', fontSize: 12, fontWeight: 700, letterSpacing: '0.08em', color: '#fff',
              }}>⊘ BLOCK TIME</button>
            </div>
            {closuresErr && <div style={{ fontSize: 12, color: '#f0a0a0', marginBottom: 10 }}>Blocked time didn&apos;t load ({closuresErr}). Closures may be missing from the calendar.</div>}

            {/* Nav */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 24 }}>
              <button onClick={() => calNav(-1)} style={{ background: 'transparent', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', padding: '8px 16px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 13 }}>&larr; PREV</button>
              <div style={{ textAlign: 'center', flex: '1 1 120px' }}>
                <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: isMobile ? 20 : 24, letterSpacing: '0.05em' }}>{calHeaderLabel}</div>
                {calMode === 'day' && isToday && <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)', letterSpacing: '0.15em', marginTop: 4 }}>TODAY</div>}
                <input type="date" value={calDate} onChange={e => { if (e.target.value) setCalDate(e.target.value) }}
                  style={{ marginTop: 6, background: 'transparent', border: '1px solid rgba(255,255,255,0.15)', color: 'rgba(255,255,255,0.7)', padding: '4px 8px', fontFamily: 'Inter, sans-serif', fontSize: 12, colorScheme: 'dark' }} />
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                {calMode !== 'day' && <button onClick={() => setCalDate(todayStr())} title="Jump to today" style={{ background: 'transparent', border: '1px solid rgba(255,255,255,0.15)', color: 'rgba(255,255,255,0.7)', padding: '8px 12px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 13 }}>TODAY</button>}
                <button onClick={() => fetchBookings()} title="Reload bookings" style={{ background: 'transparent', border: '1px solid rgba(255,255,255,0.15)', color: 'rgba(255,255,255,0.7)', padding: '8px 13px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 13 }}>{loading ? '…' : '↻'}</button>
                <button onClick={() => calNav(1)} style={{ background: 'transparent', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', padding: '8px 16px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 13 }}>NEXT &rarr;</button>
              </div>
            </div>

            {calMode === 'day' && (
            <div style={{ overflowX: 'auto' }}>
              <div style={{ minWidth: TIME_COL + TOUR_COL + CAL_SETS.length * SET_COL, position: 'relative' }}>
                <div style={{ display: 'flex', borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: 12 }}>
                  <div style={{ width: TIME_COL, flexShrink: 0 }} />
                  <div style={{ width: TOUR_COL, flexShrink: 0, textAlign: 'center', fontSize: 10, letterSpacing: '0.12em', color: '#5eead4' }}>
                    TOURS
                  </div>
                  {CAL_SETS.map(s => (
                    <div key={s} style={{ width: SET_COL, flexShrink: 0, textAlign: 'center', fontSize: 10, letterSpacing: '0.12em', color: 'rgba(255,255,255,0.4)' }}>
                      {s.toUpperCase()}
                    </div>
                  ))}
                </div>

                <div style={{ display: 'flex', position: 'relative' }}>
                  <div style={{ width: TIME_COL, flexShrink: 0 }}>
                    {HOURS.map(h => (
                      <div key={h} style={{ height: SLOT_H * 2, borderTop: '1px solid rgba(255,255,255,0.06)', display: 'flex', alignItems: 'flex-start', paddingTop: 4 }}>
                        <span style={{ fontSize: 10, color: 'rgba(255,255,255,0.3)', letterSpacing: '0.05em' }}>
                          {fmt12(h)}
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* TOURS lane */}
                  <div style={{ width: TOUR_COL, flexShrink: 0, position: 'relative', borderLeft: '1px solid rgba(255,255,255,0.06)', background: 'rgba(45,212,191,0.03)' }}>
                    {HOURS.map(h => (
                      <div key={h} style={{ height: SLOT_H * 2, borderTop: '1px solid rgba(255,255,255,0.06)' }} />
                    ))}
                    {dayTours.map(t => {
                      const startH  = localHour(t.start_time)
                      const endH    = localHour(t.end_time)
                      const gridH   = HOURS.length * SLOT_H * 2
                      // A custom-time tour can sit outside the 9–10 grid; clamp it into
                      // view rather than rendering it where nobody will scroll.
                      const top     = Math.min(Math.max((startH - CAL_START) * SLOT_H * 2, 0), gridH - 30)
                      const height  = Math.max((endH - startH) * SLOT_H * 2 - 4, 28)
                      const pending = t.status === 'pending'
                      return (
                        <div key={t.id} onClick={() => openTour(t)}
                          title={pending ? 'Tour request — not approved yet' : 'Confirmed tour'}
                          style={{
                            position: 'absolute', top, left: 4, right: 4, height,
                            background: pending ? 'rgba(45,212,191,0.10)' : 'rgba(45,212,191,0.20)',
                            border: pending ? '1px dashed rgba(45,212,191,0.75)' : '1px solid rgba(45,212,191,0.75)',
                            borderRadius: 2, padding: '4px 6px', cursor: 'pointer', overflow: 'hidden',
                          }}>
                          {/* A 30-minute block is ~40px. A wrapped name eats the second
                              line, so both lines are pinned to one line each. */}
                          <div style={{ fontSize: 10, color: '#5eead4', fontWeight: 600, lineHeight: 1.3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {t.name}
                          </div>
                          <div style={{ fontSize: 9, marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            <span style={{ color: 'rgba(255,255,255,0.55)' }}>{fmtTime(t.start_time)}</span>
                            {pending && <span style={{ color: '#ffb066' }}> · NEEDS YOU</span>}
                            {t.is_custom && <span style={{ color: 'rgba(255,255,255,0.4)' }}> · CUSTOM</span>}
                          </div>
                        </div>
                      )
                    })}
                  </div>

                  {CAL_SETS.map(setName => {
                    const colBookings = dayBookings.filter(b => b.sets?.name === setName)
                    return (
                      <div key={setName} style={{ width: SET_COL, flexShrink: 0, position: 'relative', borderLeft: '1px solid rgba(255,255,255,0.06)' }}>
                        {HOURS.map(h => (
                          // Tap an empty hour to block it. Bookings and closure bands
                          // sit on top, so a tap on THEM still opens them.
                          <div key={h} title="Tap to block this time"
                            onClick={() => setBlockPrefill({ date: calDate, startHour: h, endHour: Math.min(h + 1, 24), setIds: setIdByName(setName) ? [setIdByName(setName)!] : undefined })}
                            style={{ height: SLOT_H * 2, borderTop: '1px solid rgba(255,255,255,0.06)', cursor: 'cell' }} />
                        ))}
                        {dayClosures.filter(c => closureHits(c, setName)).map(c => {
                          const { s: cs, e: ce } = closureSpanOn(c, calDate)
                          const top = Math.max(cs, CAL_START), bot = Math.min(ce, CAL_END)
                          if (bot <= top) return null
                          return (
                            <div key={c.id} onClick={() => setOpenClosure(c)} title={closureLine(c, calDate)}
                              style={{ position: 'absolute', top: (top - CAL_START) * SLOT_H * 2, left: 0, right: 0, height: (bot - top) * SLOT_H * 2,
                                background: CLOSED_BG, borderTop: '1px solid rgba(255,255,255,0.18)', borderBottom: '1px solid rgba(255,255,255,0.18)',
                                cursor: 'pointer', overflow: 'hidden', padding: '4px 6px', zIndex: 1 }}>
                              <div style={{ fontSize: 9, letterSpacing: '0.12em', color: 'rgba(255,255,255,0.55)', fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                CLOSED · {closureTitle(c)}
                              </div>
                            </div>
                          )
                        })}
                        {colBookings.map(b => {
                          const startH = localHour(b.start_time)
                          const endH   = localHour(b.end_time)
                          const top    = (startH - CAL_START) * SLOT_H * 2
                          const height = (endH - startH) * SLOT_H * 2
                          return (
                            <div key={b.id} onClick={() => setDetailBooking(b)}
                              style={{
                                position: 'absolute', top, left: 4, right: 4, height: Math.max(height - 4, 20),
                                background: b.customers?.banned
                                  ? 'rgba(239,68,68,0.18)'
                                  : b.customers?.status === 'warning'
                                    ? 'rgba(249,115,22,0.18)'
                                    : 'rgba(255,255,255,0.12)',
                                border: b.customers?.banned
                                  ? '1px solid rgba(239,68,68,0.6)'
                                  : b.customers?.status === 'warning'
                                    ? '1px solid rgba(249,115,22,0.6)'
                                    : '1px solid rgba(255,255,255,0.2)',
                                borderRadius: 2, padding: '4px 6px', cursor: 'pointer', overflow: 'hidden', zIndex: 2,
                              }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                {b.customers?.banned && <span style={{ fontSize: 8, lineHeight: 1 }}>🚫</span>}
                                {!b.customers?.banned && b.customers?.status === 'warning' && <span style={{ fontSize: 8, lineHeight: 1 }}>⚠️</span>}
                                <span style={{ fontSize: 10, color: '#fff', fontWeight: 500, lineHeight: 1.3 }}>
                                  {b.customers?.name || '—'}
                                </span>
                                <VisitChip b={b} size={8} />
                              </div>
                              <div style={{ fontSize: 9, color: 'rgba(255,255,255,0.5)', marginTop: 2 }}>
                                {fmtTime(b.start_time)} – {fmtTime(b.end_time)}
                              </div>
                              {/* Third line, amber. The block clips its own overflow, so a
                                  very short booking simply loses it rather than breaking. */}
                              {gearSummary(b) && (
                                <div style={{ fontSize: 9, color: '#e6c07a', marginTop: 2, lineHeight: 1.25 }}>
                                  GEAR · {gearSummary(b)}
                                </div>
                              )}
                              {noteSummary(b) && (
                                <div title={b.notes ?? ''} style={{ fontSize: 9, color: '#8ec5ff', marginTop: 2, lineHeight: 1.25 }}>
                                  NOTE · {noteSummary(b)}
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )
                  })}

                  {/* Full-studio buyouts (no set) — banner across all columns */}
                  {dayBookings.filter(b => !b.sets).map(b => {
                    const startH = localHour(b.start_time)
                    const endH   = localHour(b.end_time)
                    const top    = (startH - CAL_START) * SLOT_H * 2
                    const height = (endH - startH) * SLOT_H * 2
                    return (
                      <div key={b.id} onClick={() => setDetailBooking(b)}
                        style={{ position: 'absolute', top, left: TIME_COL + TOUR_COL + 4, width: CAL_SETS.length * SET_COL - 8, height: Math.max(height - 4, 20), background: 'rgba(212,168,67,0.18)', border: '1px solid rgba(212,168,67,0.6)', borderRadius: 2, padding: '4px 8px', cursor: 'pointer', overflow: 'hidden', zIndex: 6 }}>
                        <span style={{ fontSize: 10, color: '#fff', fontWeight: 600 }}>FULL STUDIO — {b.customers?.name || '—'}</span>
                        <span style={{ marginLeft: 8 }}><VisitChip b={b} size={8} /></span>
                        <span style={{ fontSize: 9, color: 'rgba(255,255,255,0.6)', marginLeft: 8 }}>{fmtTime(b.start_time)} – {fmtTime(b.end_time)}</span>
                        {noteSummary(b) && (
                          <div title={b.notes ?? ''} style={{ fontSize: 9, color: '#8ec5ff', marginTop: 2 }}>NOTE · {noteSummary(b, 160)}</div>
                        )}
                      </div>
                    )
                  })}

                  {isToday && nowHour >= CAL_START && nowHour <= CAL_END && (
                    <div style={{
                      position: 'absolute', left: 0, right: 0, top: nowTop,
                      height: 1, background: '#ff6b6b', pointerEvents: 'none', zIndex: 10,
                    }}>
                      <div style={{ position: 'absolute', left: 0, top: -3, width: 7, height: 7, borderRadius: '50%', background: '#ff6b6b' }} />
                    </div>
                  )}
                </div>
              </div>
            </div>
            )}

            {/* WEEK — day-by-day agenda for the week */}
            {calMode === 'week' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {Array.from({ length: 7 }, (_, i) => addDays(weekStart(calDate), i)).map(dateStr => {
                  const list  = (bkByDate[dateStr] || []).slice().sort(sortByStart)
                  const tlist = (trByDate[dateStr] || []).slice().sort(byStart)
                  const clist = clByDate[dateStr] || []
                  return (
                    <div key={dateStr} style={{ border: '1px solid rgba(255,255,255,0.08)', borderRadius: 8, overflow: 'hidden' }}>
                      <button onClick={() => { setCalDate(dateStr); setCalMode('day') }} style={{ width: '100%', textAlign: 'left', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: dateStr === todayStr() ? 'rgba(212,168,67,0.12)' : 'rgba(255,255,255,0.03)', border: 'none', padding: '12px 14px', cursor: 'pointer', color: '#fff', fontFamily: 'Inter, sans-serif', fontSize: 13, fontWeight: 600 }}>
                        <span>{shortDayLabel(dateStr)}</span>
                        <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>
                          {clist.length ? <span style={{ color: 'rgba(255,255,255,0.7)' }}>CLOSED{list.length || tlist.length ? ' · ' : ''}</span> : null}
                          {list.length ? `${list.length} booking${list.length > 1 ? 's' : ''}` : tlist.length || clist.length ? '' : '—'}
                          {tlist.length ? <span style={{ color: '#5eead4' }}>{list.length ? ' · ' : ''}{tlist.length} tour{tlist.length > 1 ? 's' : ''}</span> : null}
                        </span>
                      </button>
                      {clist.map(c => (
                        <div key={c.id} onClick={() => setOpenClosure(c)} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '10px 14px', borderTop: '1px solid rgba(255,255,255,0.05)', background: CLOSED_BG, cursor: 'pointer' }}>
                          <div>
                            <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.8)', fontWeight: 600 }}>CLOSED · {closureTitle(c)}</div>
                            <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)' }}>{closureLine(c, dateStr)}</div>
                          </div>
                        </div>
                      ))}
                      {tlist.map(t => (
                        <div key={t.id} onClick={() => openTour(t)} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '10px 14px', borderTop: '1px solid rgba(255,255,255,0.05)', borderLeft: '3px solid rgba(45,212,191,0.7)', cursor: 'pointer' }}>
                          <div>
                            <div style={{ fontSize: 13, color: '#5eead4' }}>
                              {t.status === 'pending' ? 'TOUR REQUEST' : 'TOUR'} · {t.name}
                            </div>
                            <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)' }}>
                              {t.phone}{t.is_custom ? ' · CUSTOM TIME' : ''}
                            </div>
                          </div>
                          <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.6)', whiteSpace: 'nowrap' }}>{fmtTime(t.start_time)}–{fmtTime(t.end_time)}</div>
                        </div>
                      ))}
                      {list.map(b => (
                        <div key={b.id} onClick={() => setDetailBooking(b)} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '10px 14px', borderTop: '1px solid rgba(255,255,255,0.05)', cursor: 'pointer' }}>
                          <div>
                            <div style={{ fontSize: 13, color: '#fff', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>{b.customers?.name || '—'} <VisitChip b={b} /></div>
                            <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)' }}>{b.sets?.name || 'Full Studio'}</div>
                            {gearSummary(b) && (
                              <div style={{ fontSize: 10, color: '#e6c07a', marginTop: 3 }}>GEAR · {gearSummary(b)}</div>
                            )}
                            {noteSummary(b) && (
                              <div style={{ fontSize: 10, color: '#8ec5ff', marginTop: 3 }}>NOTE · {noteSummary(b, 160)}</div>
                            )}
                          </div>
                          <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.6)', whiteSpace: 'nowrap' }}>{fmtTime(b.start_time)}–{fmtTime(b.end_time)}</div>
                        </div>
                      ))}
                    </div>
                  )
                })}
              </div>
            )}

            {/* MONTH — grid with per-day counts; tap a day to open it */}
            {calMode === 'month' && (
              <div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', gap: 4, marginBottom: 6 }}>
                  {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => <div key={i} style={{ textAlign: 'center', fontSize: 10, letterSpacing: '0.08em', color: 'rgba(255,255,255,0.3)' }}>{d}</div>)}
                </div>
                <div ref={monthGridRef} style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', gap: 4 }}>
                  {monthGridDates(calDate).map((dateStr, _i, all) => {
                    // Desktop: size the rows so the whole month fits the window
                    // (square cells were ~240px tall on a wide screen). Phone keeps
                    // squares. --svh, not vh: body is zoomed 1.25x on desktop.
                    const rows = Math.ceil(all.length / 7)
                    const cellSize: React.CSSProperties = isMobile
                      ? { aspectRatio: '1 / 1' }
                      : monthAvail != null
                        ? { height: Math.max(64, Math.floor((monthAvail - (rows - 1) * 4) / rows)) }
                        : { height: 96 }
                    const inMonth = dateStr.slice(0, 7) === calDate.slice(0, 7)
                    const count  = (bkByDate[dateStr] || []).length
                    const tcount = (trByDate[dateStr] || []).length
                    const dcl    = clByDate[dateStr] || []
                    // Fully closed = a whole-studio closure covering the entire day.
                    const fullClosed = dcl.some(c => !c.setIds && closureSpanOn(c, dateStr).allDay)
                    const isTod = dateStr === todayStr()
                    // Desktop lists what's on the day; phone keeps the compact counts.
                    const cellH = typeof cellSize.height === 'number' ? cellSize.height : 96
                    const maxLines = Math.max(1, Math.floor((cellH - 30) / 17))
                    const short = (iso: string) => fmtTime(iso).replace(':00', '').replace(' ', '').toLowerCase()
                    const lines: { key: string; text: string; color: string }[] = isMobile ? [] : [
                      ...dcl.map(c => ({ key: `c-${c.id}`, text: `CLOSED · ${closureTitle(c)}`, color: 'rgba(255,255,255,0.6)' })),
                      ...(trByDate[dateStr] || []).slice().sort(byStart).map(t => ({ key: `t-${t.id}`, text: `${short(t.start_time)} Tour · ${t.name}`, color: '#5eead4' })),
                      ...(bkByDate[dateStr] || []).slice().sort(sortByStart).map(b => ({
                        key: `b-${b.id}`,
                        text: `${short(b.start_time)} ${b.sets?.name ?? 'Buyout'} · ${b.customers?.name || '—'}`,
                        color: b.customers?.banned ? '#f87171' : !b.sets ? '#e6c07a' : 'rgba(255,255,255,0.82)',
                      })),
                    ]
                    const shown = lines.length > maxLines ? lines.slice(0, maxLines - 1) : lines
                    const more = lines.length - shown.length
                    return (
                      <button key={dateStr} onClick={() => { setCalDate(dateStr); setCalMode('day') }} style={{ ...cellSize, overflow: 'hidden', minWidth: 0, border: '1px solid rgba(255,255,255,0.06)', background: isTod ? 'rgba(212,168,67,0.16)' : dcl.length ? CLOSED_BG : (count || tcount) ? 'rgba(255,255,255,0.04)' : 'transparent', cursor: 'pointer', padding: '5px 5px', display: 'flex', flexDirection: 'column', gap: 2, opacity: inMonth ? 1 : 0.3, color: '#fff' }}>
                        <span style={{ fontSize: 12, fontWeight: isTod ? 700 : 500, textAlign: 'left' }}>{Number(dateStr.slice(8, 10))}</span>
                        {!isMobile && shown.map(l => (
                          <span key={l.key} style={{ fontSize: 11, lineHeight: '15px', color: l.color, textAlign: 'left', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', width: '100%' }}>{l.text}</span>
                        ))}
                        {!isMobile && more > 0 && <span style={{ fontSize: 10.5, lineHeight: '15px', color: 'rgba(255,255,255,0.45)', textAlign: 'left' }}>+{more} more</span>}
                        {isMobile && dcl.length > 0 && <span style={{ fontSize: 8.5, letterSpacing: '0.08em', color: 'rgba(255,255,255,0.6)', textAlign: 'left', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{fullClosed ? 'CLOSED' : 'PART CLOSED'}</span>}
                        {isMobile && (count > 0 || tcount > 0) && (
                          <span style={{ fontSize: 10, marginTop: 'auto', textAlign: 'left', display: 'flex', gap: 4, alignItems: 'baseline' }}>
                            {count > 0 && <span style={{ color: 'rgba(255,255,255,0.6)' }}>{count}</span>}
                            {tcount > 0 && <span style={{ color: '#5eead4' }}>{tcount}T</span>}
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {/* AGENDA — chronological list of upcoming bookings and tours */}
            {calMode === 'agenda' && (() => {
              // Anchored to the selected date: shows that day and everything after,
              // grouped by day. Arrow / pick a past date to look back.
              // Bookings and tours are merged and sorted together so the list reads
              // as the day actually runs, not bookings-then-tours.
              const items: Array<{ start: string; booking?: Booking; tour?: TourRequest; closure?: Occurrence; cdate?: string }> = [
                ...Object.entries(clByDate)
                  .filter(([d]) => d >= calDate)
                  .flatMap(([d, list]) => list.map(c => {
                    const { s: cs } = closureSpanOn(c, d)
                    // sort key: that day at the closure's start hour (midnight for all-day)
                    return { start: bookingHourToISO(d, cs), closure: c, cdate: d }
                  })),
                ...bookings
                  .filter(b => b.status !== 'cancelled' && localDateStr(b.start_time) >= calDate)
                  .map(b => ({ start: b.start_time, booking: b })),
                ...calTours
                  .filter(t => localDateStr(t.start_time) >= calDate)
                  .map(t => ({ start: t.start_time, tour: t })),
              ].sort((x, y) => new Date(x.start).getTime() - new Date(y.start).getTime())
              // EVERY day gets a header, empty or not. Without this a day with no bookings
              // simply vanished, so the first header on screen read as "today" when it was
              // really tomorrow. Empty days get a dim "No bookings" row; 3+ empty days in a
              // row collapse into one range line so a quiet week doesn't bury the list.
              const today = todayStr()
              const dayTag = (d: string) => d === today ? 'TODAY' : d === addDays(today, 1) ? 'TOMORROW' : ''
              const byDay: Record<string, typeof items> = {}
              for (const it of items) { const d = it.cdate || localDateStr(it.start); (byDay[d] ||= []).push(it) }
              const lastDay = items.length ? Object.keys(byDay).sort().slice(-1)[0] : calDate
              type Block = { kind: 'day'; d: string } | { kind: 'empty'; from: string; to: string }
              const blocks: Block[] = []
              for (let d = calDate; d <= lastDay; d = addDays(d, 1)) {
                if (byDay[d]) { blocks.push({ kind: 'day', d }); continue }
                let to = d
                while (addDays(to, 1) <= lastDay && !byDay[addDays(to, 1)]) to = addDays(to, 1)
                if (to === d || addDays(d, 1) === to) {
                  // 1 or 2 empty days: show each on its own
                  blocks.push({ kind: 'empty', from: d, to: d })
                  if (to !== d) blocks.push({ kind: 'empty', from: to, to })
                } else blocks.push({ kind: 'empty', from: d, to })
                d = to
              }
              const headerStyle = { fontSize: 11, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.4)', margin: '10px 0 6px' } as const
              const tagEl = (d: string) => dayTag(d) ? <span style={{ marginLeft: 8, color: '#e6c07a' }}>· {dayTag(d)}</span> : null
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {blocks.map(bl => bl.kind === 'empty' ? (
                    <div key={`empty-${bl.from}`}>
                      <div style={headerStyle}>
                        {bl.from === bl.to ? shortDayLabel(bl.from).toUpperCase() : `${shortDayLabel(bl.from).toUpperCase()} – ${shortDayLabel(bl.to).toUpperCase()}`}
                        {bl.from === bl.to && tagEl(bl.from)}
                      </div>
                      <div style={{ border: '1px dashed rgba(255,255,255,0.1)', borderRadius: 8, padding: '10px 14px', fontSize: 12, color: 'rgba(255,255,255,0.3)' }}>
                        No bookings{!items.length ? ' on or after this date' : ''}
                      </div>
                    </div>
                  ) : (
                    <div key={`day-${bl.d}`} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={headerStyle}>{shortDayLabel(bl.d).toUpperCase()}{tagEl(bl.d)}</div>
                  {byDay[bl.d].map(item => {
                    const t = item.tour
                    const b = item.booking
                    const c = item.closure
                    return (
                      <div key={c ? `cl-${c.id}-${item.cdate}` : t ? `tour-${t.id}` : `bk-${b!.id}`}>
                        {c ? (
                          <div onClick={() => setOpenClosure(c)} style={{ background: CLOSED_BG, border: '1px solid rgba(255,255,255,0.15)', borderRadius: 8, padding: '12px 14px', cursor: 'pointer' }}>
                            <div style={{ fontSize: 14, color: 'rgba(255,255,255,0.85)', fontWeight: 600 }}>CLOSED · {closureTitle(c)}</div>
                            <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.45)' }}>{closureLine(c, item.cdate!)}</div>
                          </div>
                        ) : t ? (
                          <div onClick={() => openTour(t)} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, background: '#141414', border: t.status === 'pending' ? '1px dashed rgba(45,212,191,0.6)' : '1px solid rgba(45,212,191,0.5)', borderRadius: 8, padding: '12px 14px', cursor: 'pointer' }}>
                            <div>
                              <div style={{ fontSize: 14, color: '#5eead4' }}>
                                {t.status === 'pending' ? 'TOUR REQUEST' : 'TOUR'} · {t.name}
                              </div>
                              <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.45)' }}>
                                {t.phone}{t.is_custom ? ' · CUSTOM TIME' : ''}
                              </div>
                            </div>
                            <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                              <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.7)' }}>{fmtTime(t.start_time)}–{fmtTime(t.end_time)}</div>
                              {t.status === 'pending' && <div style={{ fontSize: 11, color: '#ffb066' }}>NEEDS YOU</div>}
                            </div>
                          </div>
                        ) : (
                          <div onClick={() => setDetailBooking(b!)} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, background: '#141414', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 8, padding: '12px 14px', cursor: 'pointer' }}>
                            <div>
                              <div style={{ fontSize: 14, color: '#fff', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>{b!.customers?.name || '—'} <VisitChip b={b!} /></div>
                              <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.45)' }}>{b!.sets?.name || 'Full Studio'}</div>
                              {gearSummary(b!) && (
                                <div style={{ fontSize: 11, color: '#e6c07a', marginTop: 3 }}>GEAR · {gearSummary(b!)}</div>
                              )}
                              {noteSummary(b!) && (
                                <div style={{ fontSize: 11, color: '#8ec5ff', marginTop: 3, whiteSpace: 'normal' }}>NOTE · {noteSummary(b!, 160)}</div>
                              )}
                            </div>
                            <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}><div style={{ fontSize: 12, color: 'rgba(255,255,255,0.7)' }}>{fmtTime(b!.start_time)}–{fmtTime(b!.end_time)}</div>{b!.total_amount != null && <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>{moneyLabel(b!)}</div>}</div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                    </div>
                  ))}
                </div>
              )
            })()}
          </div>
        )}

        {/* ── USAGE VIEW ────────────────────────────────────────────────────── */}
        {view === 'usage' && (
          <div style={{ maxWidth: 720, paddingBottom: 80 }}>
            <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 28, letterSpacing: '0.05em', marginBottom: 8 }}>USAGE & LIMITS</div>
            <p style={{ margin: '0 0 24px', fontFamily: 'Inter', fontSize: 13, color: 'rgba(255,255,255,0.45)', lineHeight: 1.6 }}>
              Where you stand against each service&apos;s free-tier limit. Email and text counts are estimated from booking volume. Vercel bandwidth isn&apos;t shown here — check it in your Vercel dashboard.
            </p>
            {usageLoading ? (
              <div style={{ fontFamily: 'Inter', fontSize: 13, color: 'rgba(255,255,255,0.3)' }}>Loading…</div>
            ) : !usage?.metrics ? (
              <div style={{ fontFamily: 'Inter', fontSize: 13, color: 'rgba(255,255,255,0.3)' }}>Couldn&apos;t load usage.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {usage.metrics.map((m: any) => {
                  const fmt = (v: number) => m.unit === 'bytes'
                    ? (v >= 1073741824 ? (v / 1073741824).toFixed(2) + ' GB' : (v / 1048576).toFixed(1) + ' MB')
                    : Number(v).toLocaleString()
                  const pct = m.limit ? Math.min(100, Math.round((m.value / m.limit) * 100)) : null
                  const color = pct == null ? 'rgba(255,255,255,0.3)' : pct >= 90 ? '#ef4444' : pct >= 70 ? '#f59e0b' : '#4ade80'
                  return (
                    <div key={m.key} style={{ background: '#0f0f0f', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 8, padding: '16px 18px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: pct != null ? 8 : 4, gap: 12 }}>
                        <div style={{ fontFamily: 'Inter', fontSize: 13, fontWeight: 600, color: '#fff' }}>
                          {m.label}<span style={{ color: 'rgba(255,255,255,0.3)', fontWeight: 400 }}> · {m.service}</span>
                        </div>
                        <div style={{ fontFamily: 'Inter', fontSize: 13, color: '#fff', whiteSpace: 'nowrap' }}>
                          {fmt(m.value)}{m.limit != null ? <span style={{ color: 'rgba(255,255,255,0.35)' }}>{' / ' + fmt(m.limit) + (pct != null ? ` (${pct}%)` : '')}</span> : null}
                        </div>
                      </div>
                      {m.limit != null && (
                        <div style={{ height: 6, background: 'rgba(255,255,255,0.08)', borderRadius: 3, overflow: 'hidden', marginBottom: 8 }}>
                          <div style={{ height: '100%', width: `${pct}%`, background: color }} />
                        </div>
                      )}
                      <div style={{ fontFamily: 'Inter', fontSize: 11, color: 'rgba(255,255,255,0.35)', lineHeight: 1.5 }}>{m.note}</div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {/* ── EMAILS VIEW ───────────────────────────────────────────────────── */}
        {view === 'emails' && (
          <div style={{ maxWidth: 760, paddingBottom: 80 }}>
            <div style={{ marginBottom: 32 }}>
              <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 28, letterSpacing: '0.05em', marginBottom: 8 }}>
                EMAIL SETTINGS
              </div>
              <p style={{ margin: 0, fontSize: 13, color: 'rgba(255,255,255,0.45)', lineHeight: 1.6 }}>
                Control which emails get sent and customize their subject lines.
                Email bodies are branded templates — contact your developer to change the HTML layout.
              </p>
            </div>

            <ReviewSettingsCard />

            {/* Ban message */}
            <div style={{ background: 'rgba(239,68,68,0.05)', border: '1px solid rgba(239,68,68,0.15)', padding: '20px 24px', marginBottom: 32 }}>
              <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.15em', color: 'rgba(239,68,68,0.7)', marginBottom: 8 }}>⊘ BANNED CUSTOMER MESSAGE</div>
              <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)', marginBottom: 14, lineHeight: 1.5 }}>
                Shown on the booking page when a banned customer attempts to book. Keep it vague — don't mention the ban.
              </div>
              <textarea
                value={banMessage}
                onChange={e => { setBanMessage(e.target.value); setBanMessageSaved(false) }}
                rows={3}
                style={{ width: '100%', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', color: '#fff', fontFamily: 'Inter, sans-serif', fontSize: 13, padding: '10px 12px', resize: 'vertical', outline: 'none', boxSizing: 'border-box' as const, lineHeight: 1.6 }}
              />
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 10 }}>
                <button
                  disabled={banMessageSaving}
                  onClick={async () => {
                    setBanMessageSaving(true)
                    const res = await fetch('/api/admin/settings', {
                      method: 'PATCH',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ key: 'ban_message', value: banMessage }),
                    })
                    if (res.ok) setBanMessageSaved(true)
                    setBanMessageSaving(false)
                  }}
                  style={{ background: banMessageSaving ? 'rgba(255,255,255,0.1)' : '#fff', border: 'none', padding: '7px 18px', cursor: banMessageSaving ? 'default' : 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, fontWeight: 600, letterSpacing: '0.12em', color: '#000' }}>
                  {banMessageSaving ? 'SAVING…' : 'SAVE'}
                </button>
                <button
                  onClick={() => { setBanMessage('We were unable to process your booking. Please contact the studio directly at (832) 408-1631.'); setBanMessageSaved(false) }}
                  style={{ background: 'transparent', border: 'none', padding: '7px 0', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: '0.08em' }}>
                  RESET TO DEFAULT
                </button>
                {banMessageSaved && <span style={{ fontSize: 12, color: '#4ade80' }}>✓ Saved</span>}
              </div>
            </div>

            {emailLoading ? (
              <div style={{ color: 'rgba(255,255,255,0.3)', fontSize: 13, padding: '40px 0' }}>Loading...</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                {emailSettings.map(s => {
                  const isEditing = emailEditKey === s.key
                  const isSaving  = emailSaving === s.key

                  const isPreviewing = emailPreviewKey === s.key

                  return (
                    <div key={s.key} style={{
                      background: '#0d0d0d',
                      border: isEditing || isPreviewing ? '1px solid rgba(255,255,255,0.2)' : '1px solid rgba(255,255,255,0.06)',
                      padding: '24px 28px',
                      transition: 'border-color 0.15s',
                    }}>
                      {/* Header row */}
                      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16 }}>
                        <div style={{ flex: 1 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 6 }}>
                            {/* Enable/disable toggle */}
                            <button
                              onClick={() => saveEmailSetting(s.key, { enabled: !s.enabled, subject: s.subject })}
                              disabled={isSaving}
                              style={{
                                width: 40, height: 22, borderRadius: 11,
                                background: s.enabled ? '#4ade80' : 'rgba(255,255,255,0.12)',
                                border: 'none', cursor: 'pointer', position: 'relative',
                                transition: 'background 0.2s', flexShrink: 0,
                              }}
                            >
                              <span style={{
                                position: 'absolute', top: 3, width: 16, height: 16, borderRadius: '50%',
                                background: '#fff',
                                left: s.enabled ? 21 : 3,
                                transition: 'left 0.2s',
                              }} />
                            </button>
                            <span style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 16, letterSpacing: '0.05em', color: s.enabled ? '#fff' : 'rgba(255,255,255,0.4)' }}>
                              {s.label}
                            </span>
                            {!s.enabled && (
                              <span style={{ fontSize: 10, color: 'rgba(255,255,255,0.25)', letterSpacing: '0.1em' }}>DISABLED</span>
                            )}
                          </div>
                          <p style={{ margin: 0, fontSize: 12, color: 'rgba(255,255,255,0.4)', lineHeight: 1.5 }}>{s.description}</p>
                        </div>

                        <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                          <button
                            onClick={() => {
                              setEmailPreviewKey(isPreviewing ? null : s.key)
                              if (!isPreviewing) setEmailEditKey(null)
                            }}
                            style={{
                              background: isPreviewing ? 'rgba(212,168,67,0.15)' : 'transparent',
                              border: isPreviewing ? '1px solid rgba(212,168,67,0.4)' : '1px solid rgba(255,255,255,0.15)',
                              color: isPreviewing ? '#d4a843' : 'rgba(255,255,255,0.35)',
                              padding: '6px 16px', cursor: 'pointer',
                              fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.1em',
                            }}>
                            {isPreviewing ? 'CLOSE' : 'PREVIEW'}
                          </button>
                          <button
                            onClick={() => {
                              if (isEditing) {
                                setEmailEditKey(null)
                              } else {
                                setEmailEditKey(s.key)
                                setEmailDraft({ subject: s.subject ?? '' })
                                setEmailPreviewKey(null)
                              }
                            }}
                            style={{
                              background: 'transparent', border: '1px solid rgba(255,255,255,0.15)',
                              color: isEditing ? 'rgba(255,255,255,0.6)' : 'rgba(255,255,255,0.35)',
                              padding: '6px 16px', cursor: 'pointer',
                              fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.1em',
                            }}>
                            {isEditing ? 'CLOSE' : 'EDIT'}
                          </button>
                        </div>
                      </div>

                      {/* Subject preview (collapsed) */}
                      {!isEditing && (
                        <div style={{ marginTop: 16, padding: '10px 14px', background: 'rgba(255,255,255,0.03)', borderLeft: '2px solid rgba(255,255,255,0.1)' }}>
                          <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.3)', letterSpacing: '0.1em', marginBottom: 4 }}>SUBJECT</div>
                          <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.65)', fontStyle: s.subject ? 'normal' : 'italic' }}>
                            {s.subject || s.defaultSubject}
                            {!s.subject && <span style={{ fontSize: 10, color: 'rgba(255,255,255,0.25)', marginLeft: 8 }}>(default)</span>}
                          </div>
                        </div>
                      )}

                      {/* Edit panel (expanded) */}
                      {isEditing && (
                        <div style={{ marginTop: 20, borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
                          <div>
                            <label style={labelStyle}>SUBJECT LINE</label>
                            <div style={{ position: 'relative' }}>
                              <input
                                type="text"
                                value={emailDraft.subject ?? s.subject ?? ''}
                                onChange={e => setEmailDraft(d => ({ ...d, subject: e.target.value }))}
                                placeholder={s.defaultSubject}
                                style={{ ...inputStyle, paddingRight: 90 }}
                              />
                              {(emailDraft.subject || s.subject) && (
                                <button
                                  onClick={() => setEmailDraft(d => ({ ...d, subject: '' }))}
                                  style={{
                                    position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)',
                                    background: 'transparent', border: 'none', cursor: 'pointer',
                                    fontSize: 10, color: 'rgba(255,255,255,0.35)', letterSpacing: '0.1em',
                                  }}>
                                  RESET
                                </button>
                              )}
                            </div>
                            <div style={{ marginTop: 6, fontSize: 11, color: 'rgba(255,255,255,0.25)' }}>
                              Available variables: <code style={{ color: 'rgba(255,255,255,0.4)' }}>{'{customer}'}</code> <code style={{ color: 'rgba(255,255,255,0.4)' }}>{'{set}'}</code> <code style={{ color: 'rgba(255,255,255,0.4)' }}>{'{date}'}</code>
                            </div>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                            <button
                              onClick={async () => {
                                const subjectVal = emailDraft.subject?.trim() || null
                                await saveEmailSetting(s.key, { enabled: s.enabled, subject: subjectVal })
                                setEmailEditKey(null)
                              }}
                              disabled={isSaving}
                              style={{
                                background: '#fff', border: 'none', padding: '10px 24px', cursor: 'pointer',
                                fontFamily: 'Inter, sans-serif', fontSize: 11, fontWeight: 500, letterSpacing: '0.15em', color: '#080808',
                              }}>
                              {isSaving ? 'SAVING...' : 'SAVE'}
                            </button>
                            {emailSaveMsg && emailSaving === null && (
                              <span style={{ fontSize: 12, color: '#4ade80' }}>✓ {emailSaveMsg}</span>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Preview panel */}
                      {isPreviewing && (
                        <div style={{ marginTop: 20, borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 20 }}>
                          <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.3)', letterSpacing: '0.1em', marginBottom: 12 }}>EMAIL PREVIEW — sample data</div>
                          <iframe
                            src={`/api/admin/email-preview/${s.key}`}
                            style={{
                              width: '100%',
                              height: 700,
                              border: 'none',
                              borderRadius: 6,
                              display: 'block',
                            }}
                            title={`Preview: ${s.label}`}
                          />
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}

          </div>
        )}

        {/* ── SETS MANAGER ──────────────────────────────────────────────── */}
        {view === 'sets' && (
          <div style={{ paddingBottom: 80 }}>

            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 28 }}>
              <div>
                <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 28, letterSpacing: '0.05em', marginBottom: 4 }}>SETS</div>
                <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.4)' }}>
                  Manage studio sets. Inactive sets are hidden from booking &amp; availability but still recognized by the Acuity sync — use them for promotional / seasonal sets.
                </div>
              </div>
              {setEditId === null && (
                <button onClick={startNewSet} style={{
                  background: '#fff', border: 'none', padding: '10px 18px', cursor: 'pointer', flexShrink: 0,
                  fontFamily: 'Inter, sans-serif', fontSize: 11, fontWeight: 600, letterSpacing: '0.12em', color: '#080808',
                }}>
                  + NEW SET
                </button>
              )}
            </div>

            {/* Full-warehouse buyout rate */}
            <div style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.1)', padding: '20px 24px', marginBottom: 28 }}>
              <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.5)', marginBottom: 8 }}>$ FULL STUDIO BUYOUT RATE</div>
              <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)', marginBottom: 14, lineHeight: 1.5 }}>
                Flat hourly rate charged for a full-warehouse takeover. Updates the /sets and booking pages instantly.
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontFamily: 'Inter, sans-serif', fontSize: 16, color: 'rgba(255,255,255,0.6)' }}>$</span>
                <input
                  type="number"
                  value={buyoutRate}
                  onChange={e => { setBuyoutRate(e.target.value); setBuyoutSaved(false) }}
                  style={{ width: 120, background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', color: '#fff', fontFamily: 'Inter, sans-serif', fontSize: 14, padding: '10px 12px', outline: 'none', boxSizing: 'border-box' as const }}
                />
                <span style={{ fontFamily: 'Inter, sans-serif', fontSize: 13, color: 'rgba(255,255,255,0.35)' }}>/ hour</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 12 }}>
                <button
                  disabled={buyoutSaving}
                  onClick={async () => {
                    setBuyoutSaving(true)
                    const res = await fetch('/api/admin/settings', {
                      method: 'PATCH',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ key: 'buyout_rate', value: String(parseInt(buyoutRate, 10) || 0) }),
                    })
                    if (res.ok) setBuyoutSaved(true)
                    setBuyoutSaving(false)
                  }}
                  style={{ background: buyoutSaving ? 'rgba(255,255,255,0.1)' : '#fff', border: 'none', padding: '7px 18px', cursor: buyoutSaving ? 'default' : 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, fontWeight: 600, letterSpacing: '0.12em', color: '#000' }}>
                  {buyoutSaving ? 'SAVING…' : 'SAVE'}
                </button>
                {buyoutSaved && <span style={{ fontSize: 12, color: '#4ade80' }}>✓ Saved</span>}
              </div>
            </div>

            {/* Google Calendar sync toggle */}
            <div style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.1)', padding: '20px 24px', marginBottom: 28 }}>
              <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.5)', marginBottom: 8 }}>📅 GOOGLE CALENDAR SYNC</div>
              <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)', marginBottom: 14, lineHeight: 1.5 }}>
                Mirror confirmed bookings onto the madekulture Google Calendar (one event per set). Cancellations and reschedules update the calendar automatically. Turning this off stops new events — existing ones stay until their booking is cancelled.
              </div>
              <button
                disabled={gcalSyncSaving}
                onClick={async () => {
                  const next = !gcalSyncOn
                  setGcalSyncSaving(true)
                  const res = await fetch('/api/admin/settings', {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ key: 'gcal_sync_enabled', value: next ? 'true' : 'false' }),
                  })
                  if (res.ok) setGcalSyncOn(next)
                  setGcalSyncSaving(false)
                }}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 10, cursor: gcalSyncSaving ? 'default' : 'pointer',
                  background: 'transparent', border: 'none', padding: 0, fontFamily: 'Inter, sans-serif',
                }}>
                <span style={{
                  width: 40, height: 22, borderRadius: 11, position: 'relative', transition: 'background 0.15s',
                  background: gcalSyncOn ? '#4ade80' : 'rgba(255,255,255,0.15)', display: 'inline-block', flexShrink: 0,
                }}>
                  <span style={{
                    position: 'absolute', top: 2, left: gcalSyncOn ? 20 : 2, width: 18, height: 18,
                    borderRadius: '50%', background: '#fff', transition: 'left 0.15s',
                  }} />
                </span>
                <span style={{ fontSize: 12, fontWeight: 600, letterSpacing: '0.08em', color: gcalSyncOn ? '#4ade80' : 'rgba(255,255,255,0.45)' }}>
                  {gcalSyncSaving ? 'SAVING…' : gcalSyncOn ? 'ON — new bookings sync' : 'OFF — sync paused'}
                </span>
              </button>
            </div>

            {/* Default cleaning fees (discretionary) */}
            <div style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.1)', padding: '20px 24px', marginBottom: 28 }}>
              <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.5)', marginBottom: 8 }}>🧹 DEFAULT CLEANING FEES</div>
              <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)', marginBottom: 14, lineHeight: 1.5 }}>
                Pre-filled amount when you charge a cleaning fee on a booking. Nothing is charged automatically — you set the amount each time. Full-warehouse bookings are flagged for a cleaning review after checkout.
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 24, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontFamily: 'Inter, sans-serif', fontSize: 12, color: 'rgba(255,255,255,0.45)' }}>Individual set $</span>
                  <input type="number" value={cleanFeeSet} onChange={e => { setCleanFeeSet(Number(e.target.value)); setCleanDefSaved(false) }}
                    style={{ width: 90, background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', color: '#fff', fontFamily: 'Inter, sans-serif', fontSize: 14, padding: '10px 12px', outline: 'none', boxSizing: 'border-box' as const }} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontFamily: 'Inter, sans-serif', fontSize: 12, color: 'rgba(255,255,255,0.45)' }}>Full warehouse $</span>
                  <input type="number" value={cleanFeeStudio} onChange={e => { setCleanFeeStudio(Number(e.target.value)); setCleanDefSaved(false) }}
                    style={{ width: 90, background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', color: '#fff', fontFamily: 'Inter, sans-serif', fontSize: 14, padding: '10px 12px', outline: 'none', boxSizing: 'border-box' as const }} />
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 12 }}>
                <button disabled={cleanDefSaving} onClick={async () => {
                  setCleanDefSaving(true)
                  await fetch('/api/admin/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'cleaning_fee_set', value: String(cleanFeeSet || 0) }) })
                  await fetch('/api/admin/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'cleaning_fee_studio', value: String(cleanFeeStudio || 0) }) })
                  setCleanDefSaved(true); setCleanDefSaving(false)
                }} style={{ background: cleanDefSaving ? 'rgba(255,255,255,0.1)' : '#fff', border: 'none', padding: '7px 18px', cursor: cleanDefSaving ? 'default' : 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, fontWeight: 600, letterSpacing: '0.12em', color: '#000' }}>
                  {cleanDefSaving ? 'SAVING…' : 'SAVE'}
                </button>
                {cleanDefSaved && <span style={{ fontSize: 12, color: '#4ade80' }}>✓ Saved</span>}
              </div>
            </div>

            {setsError && (
              <div style={{ background: 'rgba(220,80,80,0.12)', border: '1px solid rgba(220,80,80,0.35)', color: '#f0a0a0', padding: '12px 16px', marginBottom: 20, fontSize: 13, lineHeight: 1.5 }}>
                {setsError}
              </div>
            )}

            {/* Create / edit form */}
            {setEditId !== null && (
              <div style={{ background: '#0d0d0d', border: '1px solid rgba(255,255,255,0.1)', padding: 28, marginBottom: 28 }}>
                <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 20, letterSpacing: '0.05em', marginBottom: 20 }}>
                  {setEditId === 'new' ? 'NEW SET' : 'EDIT SET'}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 18, marginBottom: 18 }}>
                  <div style={{ gridColumn: '1 / -1' }}>
                    <label style={labelStyle}>SET NAME</label>
                    <input value={setDraft.name} onChange={e => setSetDraft(d => ({ ...d, name: e.target.value }))}
                      placeholder="e.g. The Yard"
                      style={{ width: '100%', background: '#080808', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', padding: '10px 12px', fontFamily: 'Inter, sans-serif', fontSize: 14, boxSizing: 'border-box' }} />
                    <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', marginTop: 6 }}>
                      For Acuity sync to match, this should read the same as the Acuity appointment type (casing doesn&apos;t matter).
                    </div>
                  </div>

                  <div style={{ gridColumn: '1 / -1' }}>
                    <label style={labelStyle}>DESCRIPTION</label>
                    <input value={setDraft.description} onChange={e => setSetDraft(d => ({ ...d, description: e.target.value }))}
                      placeholder="e.g. 12x15ft white cinderblock walls, large windows"
                      style={{ width: '100%', background: '#080808', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', padding: '10px 12px', fontFamily: 'Inter, sans-serif', fontSize: 14, boxSizing: 'border-box' }} />
                  </div>

                  <div>
                    <label style={labelStyle}>RATE / HOUR ($)</label>
                    <input type="number" value={setDraft.rate_per_hour} onChange={e => setSetDraft(d => ({ ...d, rate_per_hour: e.target.value }))}
                      style={{ width: '100%', background: '#080808', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', padding: '10px 12px', fontFamily: 'Inter, sans-serif', fontSize: 14, boxSizing: 'border-box' }} />
                  </div>

                  <div>
                    <label style={labelStyle}>MIN HOURS</label>
                    <input type="number" value={setDraft.min_hours} onChange={e => setSetDraft(d => ({ ...d, min_hours: e.target.value }))}
                      placeholder="1"
                      style={{ width: '100%', background: '#080808', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', padding: '10px 12px', fontFamily: 'Inter, sans-serif', fontSize: 14, boxSizing: 'border-box' }} />
                  </div>

                  <div>
                    <label style={labelStyle}>CAPACITY</label>
                    <input type="number" value={setDraft.capacity} onChange={e => setSetDraft(d => ({ ...d, capacity: e.target.value }))}
                      style={{ width: '100%', background: '#080808', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', padding: '10px 12px', fontFamily: 'Inter, sans-serif', fontSize: 14, boxSizing: 'border-box' }} />
                  </div>

                  <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 13, color: 'rgba(255,255,255,0.7)' }}>
                      <input type="checkbox" checked={setDraft.is_active} onChange={e => setSetDraft(d => ({ ...d, is_active: e.target.checked }))}
                        style={{ width: 16, height: 16, accentColor: '#d4a843' }} />
                      Active (bookable now)
                    </label>
                  </div>

                  <div style={{ gridColumn: '1 / -1' }}>
                    <label style={labelStyle}>FEATURES (comma-separated)</label>
                    <input value={setDraft.features} onChange={e => setSetDraft(d => ({ ...d, features: e.target.value }))}
                      placeholder="White cinderblock, Smooth walls, Large windows"
                      style={{ width: '100%', background: '#080808', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', padding: '10px 12px', fontFamily: 'Inter, sans-serif', fontSize: 14, boxSizing: 'border-box' }} />
                    <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', marginTop: 6 }}>
                      Shown as tags on the set card.
                    </div>
                  </div>

                  <div style={{ gridColumn: '1 / -1' }}>
                    <label style={labelStyle}>URL SLUG</label>
                    <input value={setDraft.slug} onChange={e => setSetDraft(d => ({ ...d, slug: e.target.value }))}
                      placeholder="e.g. the-yard"
                      style={{ width: '100%', background: '#080808', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', padding: '10px 12px', fontFamily: 'Inter, sans-serif', fontSize: 14, boxSizing: 'border-box' }} />
                    <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', marginTop: 6 }}>
                      Used in booking links (lowercase, hyphens, no spaces). Don&apos;t change this on an existing set unless you know what you&apos;re doing — it&apos;s how bookings and the calendar identify the set.
                    </div>
                  </div>

                  <div>
                    <label style={labelStyle}>DIMENSIONS</label>
                    <input value={setDraft.dimensions} onChange={e => setSetDraft(d => ({ ...d, dimensions: e.target.value }))}
                      placeholder="e.g. 12 × 15 ft"
                      style={{ width: '100%', background: '#080808', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', padding: '10px 12px', fontFamily: 'Inter, sans-serif', fontSize: 14, boxSizing: 'border-box' }} />
                  </div>

                  <div>
                    <label style={labelStyle}>DISPLAY ORDER</label>
                    <input type="number" value={setDraft.sort_order} onChange={e => setSetDraft(d => ({ ...d, sort_order: e.target.value }))}
                      placeholder="100"
                      style={{ width: '100%', background: '#080808', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', padding: '10px 12px', fontFamily: 'Inter, sans-serif', fontSize: 14, boxSizing: 'border-box' }} />
                    <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', marginTop: 6 }}>Lower numbers appear first.</div>
                  </div>

                  <div>
                    <label style={labelStyle}>CATEGORY</label>
                    <select value={setDraft.category} onChange={e => setSetDraft(d => ({ ...d, category: e.target.value }))}
                      style={{ width: '100%', background: '#080808', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', padding: '10px 12px', fontFamily: 'Inter, sans-serif', fontSize: 14, boxSizing: 'border-box' }}>
                      <option value="standard">Standard ($40/hr grid)</option>
                      <option value="premium">Premium (featured)</option>
                    </select>
                  </div>

                  <div style={{ gridColumn: '1 / -1' }}>
                    <label style={labelStyle}>PHOTO URL</label>
                    <input value={setDraft.photo_url} onChange={e => setSetDraft(d => ({ ...d, photo_url: e.target.value }))}
                      placeholder="/images/sets/your-set.jpg"
                      style={{ width: '100%', background: '#080808', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', padding: '10px 12px', fontFamily: 'Inter, sans-serif', fontSize: 14, boxSizing: 'border-box' }} />
                    <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', marginTop: 6 }}>
                      Leave blank to show the accent gradient instead.
                    </div>
                  </div>

                  <div style={{ gridColumn: '1 / -1' }}>
                    <label style={labelStyle}>ACCENT GRADIENT (CSS)</label>
                    <input value={setDraft.accent_gradient} onChange={e => setSetDraft(d => ({ ...d, accent_gradient: e.target.value }))}
                      placeholder="linear-gradient(135deg, #1c1c1c 0%, #2a2a2a 100%)"
                      style={{ width: '100%', background: '#080808', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', padding: '10px 12px', fontFamily: 'Inter, sans-serif', fontSize: 14, boxSizing: 'border-box' }} />
                    <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', marginTop: 6 }}>
                      Fallback background shown behind / instead of the photo.
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 12 }}>
                  <button onClick={saveSet} disabled={setsSaving} style={{
                    background: '#fff', border: 'none', padding: '11px 24px', cursor: setsSaving ? 'default' : 'pointer', opacity: setsSaving ? 0.6 : 1,
                    fontFamily: 'Inter, sans-serif', fontSize: 11, fontWeight: 600, letterSpacing: '0.12em', color: '#080808',
                  }}>
                    {setsSaving ? 'SAVING…' : 'SAVE SET'}
                  </button>
                  <button onClick={cancelEditSet} disabled={setsSaving} style={{
                    background: 'transparent', border: '1px solid rgba(255,255,255,0.15)', padding: '11px 24px', cursor: 'pointer',
                    fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.12em', color: 'rgba(255,255,255,0.5)',
                  }}>
                    CANCEL
                  </button>
                </div>
              </div>
            )}

            {/* List */}
            {setsLoading ? (
              <div style={{ ...labelStyle, textAlign: 'center', padding: 60 }}>LOADING…</div>
            ) : setsList.length === 0 ? (
              <div style={{ ...labelStyle, textAlign: 'center', padding: 60 }}>NO SETS YET</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                {setsList.map(s => (
                  <div key={s.id} style={{
                    background: '#0d0d0d', padding: '18px 24px', display: 'flex', alignItems: 'center', gap: 20,
                    opacity: s.is_active ? 1 : 0.55,
                  }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 4 }}>
                        <span style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 20, letterSpacing: '0.03em' }}>{s.name}</span>
                        <span style={{
                          fontSize: 9, fontWeight: 600, letterSpacing: '0.12em', padding: '3px 8px',
                          background: s.is_active ? 'rgba(120,200,120,0.15)' : 'rgba(255,255,255,0.08)',
                          color: s.is_active ? '#8fd49a' : 'rgba(255,255,255,0.45)',
                        }}>
                          {s.is_active ? 'ACTIVE' : 'INACTIVE'}
                        </span>
                      </div>
                      <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)', marginBottom: 4 }}>
                        ${s.rate_per_hour}/hr · {s.capacity} people{s.min_hours ? ` · ${s.min_hours}hr min` : ''}
                      </div>
                      {s.description && (
                        <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.3)' }}>{s.description}</div>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                      <button onClick={() => toggleSetActive(s)} disabled={setsBusyId === s.id} style={{
                        background: 'transparent', border: '1px solid rgba(255,255,255,0.15)', padding: '7px 14px', cursor: 'pointer',
                        fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.1em',
                        color: s.is_active ? 'rgba(255,255,255,0.45)' : '#d4a843',
                      }}>
                        {setsBusyId === s.id ? '…' : s.is_active ? 'DEACTIVATE' : 'ACTIVATE'}
                      </button>
                      <button onClick={() => startEditSet(s)} style={{
                        background: 'transparent', border: '1px solid rgba(255,255,255,0.15)', padding: '7px 14px', cursor: 'pointer',
                        fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.55)',
                      }}>
                        EDIT
                      </button>
                      <button onClick={() => deleteSet(s)} disabled={setsBusyId === s.id} style={{
                        background: 'transparent', border: '1px solid rgba(220,80,80,0.3)', padding: '7px 14px', cursor: 'pointer',
                        fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.1em', color: 'rgba(220,120,120,0.7)',
                      }}>
                        DELETE
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ── EQUIPMENT MANAGER ─────────────────────────────────────────── */}
        {/* ── CUSTOMERS ─────────────────────────────────────────────────── */}
        {view === 'customers' && (
          <div style={{ paddingBottom: 80 }}>

            {/* Header */}
            <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', alignItems: isMobile ? 'stretch' : 'flex-start', justifyContent: 'space-between', gap: isMobile ? 12 : 0, marginBottom: isMobile ? 20 : 28 }}>
              <div>
                <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 28, letterSpacing: '0.05em', marginBottom: 4 }}>CUSTOMERS</div>
                <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.4)' }}>
                  {custTotal > 0 ? `${custTotal} total` : 'No customers yet'}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <a href="/admin/inbox" style={{ display: 'inline-flex', alignItems: 'center', background: 'rgba(212,168,67,0.15)', border: '1px solid rgba(212,168,67,0.4)', color: '#e6c07a', textDecoration: 'none', padding: '9px 14px', fontFamily: '"JetBrains Mono", ui-monospace, monospace', fontSize: 11, fontWeight: 600, letterSpacing: '0.08em' }}>JUNE INBOX →</a>
                <a href="/admin/signups" style={{ display: 'inline-flex', alignItems: 'center', background: 'rgba(212,168,67,0.15)', border: '1px solid rgba(212,168,67,0.4)', color: '#e6c07a', textDecoration: 'none', padding: '9px 14px', fontFamily: '"JetBrains Mono", ui-monospace, monospace', fontSize: 11, fontWeight: 600, letterSpacing: '0.08em' }}>RECENT SIGNUPS →</a>
                <a href="/admin/portfolio" style={{ display: 'inline-flex', alignItems: 'center', background: 'rgba(212,168,67,0.15)', border: '1px solid rgba(212,168,67,0.4)', color: '#e6c07a', textDecoration: 'none', padding: '9px 14px', fontFamily: '"JetBrains Mono", ui-monospace, monospace', fontSize: 11, fontWeight: 600, letterSpacing: '0.08em' }}>PORTFOLIO MODERATION →</a>
                <a href="/admin/promos" style={{ display: 'inline-flex', alignItems: 'center', background: 'rgba(212,168,67,0.15)', border: '1px solid rgba(212,168,67,0.4)', color: '#e6c07a', textDecoration: 'none', padding: '9px 14px', fontFamily: '"JetBrains Mono", ui-monospace, monospace', fontSize: 11, fontWeight: 600, letterSpacing: '0.08em' }}>PROMO CODES →</a>
                <a href="/admin/marketing" style={{ display: 'inline-flex', alignItems: 'center', background: 'rgba(212,168,67,0.15)', border: '1px solid rgba(212,168,67,0.4)', color: '#e6c07a', textDecoration: 'none', padding: '9px 14px', fontFamily: '"JetBrains Mono", ui-monospace, monospace', fontSize: 11, fontWeight: 600, letterSpacing: '0.08em' }}>MARKETING →</a>
                <button
                  onClick={async () => {
                    setDupLoading(true)
                    setDupPanelOpen(true)
                    setDupMergeResult({})
                    const res = await fetch('/api/admin/customers/duplicates')
                    const data = await res.json()
                    setDupGroups(data.groups ?? [])
                    if (!res.ok) { setDupGroups([]); setDupLoading(false); alert(`Couldn't scan for duplicates: ${data.error || res.status}`); return }
                    // Default KEEP = members[0]: the server orders the record with a
                    // website login first, then most bookings, then oldest.
                    const defaults: Record<number, string> = {}
                    ;(data.groups ?? []).forEach((g: any, i: number) => { defaults[i] = g.members[0].id })
                    setDupPrimaryMap(defaults)
                    setDupLoading(false)
                  }}
                  style={{
                    background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)',
                    padding: '10px 18px', cursor: 'pointer', fontFamily: 'Inter, sans-serif',
                    fontSize: 11, fontWeight: 600, letterSpacing: '0.12em', color: 'rgba(255,255,255,0.6)',
                  }}>
                  ⊞ FIND DUPLICATES
                </button>
              </div>
            </div>

            {/* Duplicate consolidation panel */}
            {dupPanelOpen && (
              <div style={{ background: '#0d0d0d', border: '1px solid rgba(255,255,255,0.1)', marginBottom: 24 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 20px', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                  <div style={{ fontSize: 12, fontWeight: 600, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.5)' }}>
                    DUPLICATE CUSTOMERS {!dupLoading && `— ${dupGroups.length} group${dupGroups.length !== 1 ? 's' : ''} found`}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    {!dupLoading && dupGroups.length > 0 && (
                      <button
                        disabled={dupMergingAll}
                        onClick={async () => {
                          const safe = dupGroups.filter((g: any) => !(g.review?.length)).length
                          if (!confirm(`Merge ${safe} of ${dupGroups.length} groups? Groups flagged for review are skipped. In each group the highlighted KEEP record stays (a record with a website login is always kept). This cannot be undone.`)) return
                          setDupMergingAll(true)
                          const results: Record<number, string> = {}
                          for (let gi = 0; gi < dupGroups.length; gi++) {
                            if (dupMergeResult[gi]) continue // already merged
                            const group = dupGroups[gi]
                            if (group.review?.length) { results[gi] = 'Skipped - needs review'; continue }
                            const primaryId    = dupPrimaryMap[gi] ?? group.members[0].id
                            const duplicateIds = group.members.filter((m: any) => m.id !== primaryId).map((m: any) => m.id)
                            const res = await fetch('/api/admin/customers/merge', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ primaryId, duplicateIds }),
                            })
                            const data = await res.json()
                            results[gi] = data.success
                              ? `Merged ${data.mergedCount} record${data.mergedCount !== 1 ? 's' : ''} into primary`
                              : `Error: ${data.errors?.join(', ') || data.error || res.status}`
                          }
                          setDupMergeResult(r => ({ ...r, ...results }))
                          setDupMergingAll(false)
                          fetchCustomers(custSearch, custFilter, custPage)
                        }}
                        style={{
                          background: dupMergingAll ? 'rgba(255,255,255,0.06)' : '#fff',
                          border: 'none', padding: '7px 16px', cursor: dupMergingAll ? 'default' : 'pointer',
                          fontFamily: 'Inter, sans-serif', fontSize: 11, fontWeight: 700, letterSpacing: '0.12em',
                          color: dupMergingAll ? 'rgba(255,255,255,0.3)' : '#000',
                        }}>
                        {dupMergingAll ? 'MERGING ALL…' : `MERGE ALL SAFE (${dupGroups.filter((g: any) => !(g.review?.length)).length})`}
                      </button>
                    )}
                    <button onClick={() => setDupPanelOpen(false)} style={{ background: 'transparent', border: 'none', color: 'rgba(255,255,255,0.3)', cursor: 'pointer', fontSize: 18 }}>✕</button>
                  </div>
                </div>

                {dupLoading ? (
                  <div style={{ padding: '32px 20px', fontSize: 12, color: 'rgba(255,255,255,0.3)', letterSpacing: '0.1em' }}>SCANNING…</div>
                ) : dupGroups.length === 0 ? (
                  <div style={{ padding: '32px 20px', fontSize: 13, color: 'rgba(255,255,255,0.4)' }}>No duplicates found.</div>
                ) : dupGroups.map((group, gi) => {
                  const merged = dupMergeResult[gi]
                  if (!merged && group.members.length < 2) return null   // emptied by another group's merge
                  return (
                    <div key={gi} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)', padding: '16px 20px', opacity: merged ? 0.4 : 1 }}>
                      <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.12em', color: 'rgba(255,255,255,0.25)', marginBottom: 10 }}>
                        MATCHED BY {group.reason.toUpperCase()} — {group.members.length} RECORDS
                      </div>
                      {(group.review ?? []).map((r: string) => (
                        <div key={r} style={{ fontSize: 11, color: '#f59e0b', marginBottom: 8 }}>⚠ {r}</div>
                      ))}
                      <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 6, marginBottom: 12 }}>
                        {group.members.map((m: any) => {
                          const isPrimary = dupPrimaryMap[gi] === m.id
                          return (
                            <div key={m.id} onClick={() => setDupPrimaryMap(p => ({ ...p, [gi]: m.id }))}
                              style={{
                                display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', cursor: 'pointer',
                                background: isPrimary ? 'rgba(212,168,67,0.08)' : 'rgba(255,255,255,0.03)',
                                border: `1px solid ${isPrimary ? 'rgba(212,168,67,0.4)' : 'rgba(255,255,255,0.06)'}`,
                              }}>
                              <div style={{ width: 14, height: 14, borderRadius: '50%', border: `2px solid ${isPrimary ? '#d4a843' : 'rgba(255,255,255,0.2)'}`, background: isPrimary ? '#d4a843' : 'transparent', flexShrink: 0 }} />
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
                                  <span style={{ fontSize: 13, color: '#fff', fontWeight: 500 }}>{m.name}</span>
                                  {isPrimary && <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: '0.1em', color: '#d4a843', background: 'rgba(212,168,67,0.12)', border: '1px solid rgba(212,168,67,0.3)', padding: '1px 6px' }}>KEEP</span>}
                                  {m.hasAccount && <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: '0.1em', color: '#4ade80', background: 'rgba(74,222,128,0.1)', border: '1px solid rgba(74,222,128,0.35)', padding: '1px 6px' }}>WEBSITE LOGIN</span>}
                                  {m.hasPricing && <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: '0.1em', color: '#e6c07a', border: '1px solid rgba(212,168,67,0.3)', padding: '1px 6px' }}>SPECIAL PRICING</span>}
                                </div>
                                <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)' }}>{m.email} {m.phone ? `· ${m.phone}` : ''}</div>
                              </div>
                              <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', textAlign: 'right' as const, flexShrink: 0 }}>
                                {m.bookingCount} booking{m.bookingCount !== 1 ? 's' : ''}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                        {merged ? (
                          <span style={{ fontSize: 11, color: '#4ade80' }}>✓ {merged}</span>
                        ) : (
                          <button
                            disabled={dupMerging === gi || group.blocked}
                            onClick={async () => {
                              setDupMerging(gi)
                              const primaryId  = dupPrimaryMap[gi]
                              const duplicateIds = group.members.filter((m: any) => m.id !== primaryId).map((m: any) => m.id)
                              const res = await fetch('/api/admin/customers/merge', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ primaryId, duplicateIds }),
                              })
                              const data = await res.json()
                              if (data.success) {
                                setDupMergeResult(r => ({ ...r, [gi]: `Merged ${data.mergedCount} record${data.mergedCount !== 1 ? 's' : ''} into primary` }))
                                // Any other group still showing a now-deleted record is stale.
                                setDupGroups(gs => gs.map((g: any, j: number) => j === gi ? g : { ...g, members: g.members.filter((m: any) => !duplicateIds.includes(m.id)) }))
                                fetchCustomers(custSearch, custFilter, custPage)
                              } else {
                                setDupMergeResult(r => ({ ...r, [gi]: `Error: ${data.errors?.join(', ') || data.error || res.status}` }))
                              }
                              setDupMerging(null)
                            }}
                            style={{
                              background: '#fff', border: 'none', padding: '7px 18px', cursor: dupMerging === gi ? 'default' : 'pointer',
                              fontFamily: 'Inter, sans-serif', fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', color: '#000',
                              opacity: dupMerging === gi ? 0.5 : 1,
                            }}>
                            {dupMerging === gi ? 'MERGING…' : 'MERGE →'}
                          </button>
                        )}
                        <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.25)' }}>
                          Click a record to set it as the one to keep · All bookings + notes will be consolidated
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}


            {/* Search + filter */}
            <div style={{ display: 'flex', gap: 12, marginBottom: 16, alignItems: 'center' }}>
              <input
                placeholder="Search name, email, phone…"
                value={custSearch}
                onChange={e => {
                  setCustSearch(e.target.value)
                  if (custSearchTimer.current) clearTimeout(custSearchTimer.current)
                  custSearchTimer.current = setTimeout(() => {
                    setCustPage(1)
                    fetchCustomers(e.target.value, custFilter, 1)
                  }, 350)
                }}
                style={{ ...inputStyle, maxWidth: 320, padding: '9px 14px' }}
              />
              <div style={{ display: 'flex', gap: 4 }}>
                {(['all', 'vip', 'warning', 'banned'] as const).map(f => (
                  <button key={f} onClick={() => { setCustFilter(f); setCustPage(1); fetchCustomers(custSearch, f, 1) }}
                    style={{
                      padding: '7px 14px', border: 'none', cursor: 'pointer',
                      fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.1em', fontWeight: 500,
                      background: custFilter === f ? '#fff' : 'rgba(255,255,255,0.06)',
                      color: custFilter === f ? '#000' : 'rgba(255,255,255,0.45)',
                    }}>
                    {f.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            {/* Table */}
            <div style={{ border: '1px solid rgba(255,255,255,0.07)', overflowX: isMobile ? 'auto' : 'hidden' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '2fr 2fr 1fr 80px 80px 100px', minWidth: isMobile ? 600 : undefined, background: 'rgba(255,255,255,0.03)', padding: '10px 16px', borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
                {['NAME', 'EMAIL', 'PHONE', 'BOOKINGS', 'SPEND', 'STATUS'].map(h => (
                  <div key={h} style={{ fontFamily: 'Inter, sans-serif', fontSize: 10, fontWeight: 600, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.3)' }}>{h}</div>
                ))}
              </div>

              {custLoading ? (
                <div style={{ padding: '40px 16px', textAlign: 'center', color: 'rgba(255,255,255,0.25)', fontFamily: 'Inter, sans-serif', fontSize: 13 }}>Loading…</div>
              ) : custList.length === 0 ? (
                <div style={{ padding: '40px 16px', textAlign: 'center', color: 'rgba(255,255,255,0.25)', fontFamily: 'Inter, sans-serif', fontSize: 13 }}>No customers found</div>
              ) : custList.map(c => {
                const statusColor: Record<string, string> = { vip: '#d4a843', warning: '#f97316', banned: '#ef4444', regular: 'rgba(255,255,255,0.25)' }
                const statusBg:    Record<string, string> = { vip: 'rgba(212,168,67,0.1)', warning: 'rgba(249,115,22,0.1)', banned: 'rgba(239,68,68,0.1)', regular: 'rgba(255,255,255,0.04)' }
                const s = c.banned ? 'banned' : (c.status ?? 'regular')
                return (
                  <div key={c.id}
                    onClick={() => { setCustDetail(null); fetchCustomerDetail(c.id) }}
                    style={{
                      display: 'grid', gridTemplateColumns: '2fr 2fr 1fr 80px 80px 100px', minWidth: isMobile ? 600 : undefined,
                      padding: '13px 16px', borderBottom: '1px solid rgba(255,255,255,0.04)',
                      cursor: 'pointer', alignItems: 'center',
                      background: custDetail?.id === c.id ? 'rgba(255,255,255,0.05)' : 'transparent',
                    }}
                    onMouseEnter={e => (e.currentTarget.style.background = 'rgba(255,255,255,0.04)')}
                    onMouseLeave={e => (e.currentTarget.style.background = custDetail?.id === c.id ? 'rgba(255,255,255,0.05)' : 'transparent')}
                  >
                    <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 13, color: '#fff', fontWeight: 500, display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name || '—'}</span>
                      {c.hasCustom && (
                        <span title={`Custom settings: ${(c.customTags || []).join(', ')}`} style={{ flexShrink: 0, background: 'rgba(212,168,67,0.15)', border: '1px solid rgba(212,168,67,0.45)', color: '#e6c07a', fontSize: 9, fontWeight: 700, letterSpacing: '0.06em', padding: '1px 5px', borderRadius: 3 }}>★ CUSTOM</span>
                      )}
                    </div>
                    <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 12, color: 'rgba(255,255,255,0.5)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.email}</div>
                    <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>{c.phone || '—'}</div>
                    <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 12, color: 'rgba(255,255,255,0.55)' }}>{c.totalBookings}</div>
                    <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 12, color: 'rgba(255,255,255,0.55)' }}>${c.totalSpend.toLocaleString()}</div>
                    <div>
                      <span style={{ fontFamily: 'Inter, sans-serif', fontSize: 10, fontWeight: 600, letterSpacing: '0.1em', padding: '3px 8px', background: statusBg[s] ?? statusBg.regular, color: statusColor[s] ?? statusColor.regular, border: `1px solid ${statusColor[s] ?? statusColor.regular}30` }}>
                        {s.toUpperCase()}
                      </span>
                    </div>
                  </div>
                )
              })}
            </div>

            {/* Pagination */}
            {custTotal > 50 && (
              <div style={{ display: 'flex', gap: 8, justifyContent: 'center', marginTop: 24 }}>
                <button onClick={() => { setCustPage(p => Math.max(1, p - 1)); fetchCustomers(custSearch, custFilter, Math.max(1, custPage - 1)) }}
                  disabled={custPage === 1}
                  style={{ padding: '7px 16px', background: 'rgba(255,255,255,0.06)', border: 'none', color: custPage === 1 ? 'rgba(255,255,255,0.2)' : '#fff', cursor: custPage === 1 ? 'default' : 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 12 }}>
                  ← Prev
                </button>
                <span style={{ padding: '7px 12px', fontSize: 12, color: 'rgba(255,255,255,0.4)', fontFamily: 'Inter, sans-serif' }}>
                  Page {custPage} of {Math.ceil(custTotal / 50)}
                </span>
                <button onClick={() => { setCustPage(p => p + 1); fetchCustomers(custSearch, custFilter, custPage + 1) }}
                  disabled={custPage >= Math.ceil(custTotal / 50)}
                  style={{ padding: '7px 16px', background: 'rgba(255,255,255,0.06)', border: 'none', color: custPage >= Math.ceil(custTotal / 50) ? 'rgba(255,255,255,0.2)' : '#fff', cursor: custPage >= Math.ceil(custTotal / 50) ? 'default' : 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 12 }}>
                  Next →
                </button>
              </div>
            )}
          </div>
        )}

        {/* ── PROPS MANAGER ─────────────────────────────────────────────── */}
        {/* ── LEGAL / RENTAL AGREEMENTS ─────────────────────────────────── */}
        {view === 'legal' && (
          <div style={{ maxWidth: 860, paddingBottom: 80 }}>
            <div style={{ marginBottom: 28 }}>
              <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 28, letterSpacing: '0.05em', marginBottom: 8 }}>LEGAL — RENTAL AGREEMENTS</div>
              <p style={{ margin: 0, fontSize: 13, color: 'rgba(255,255,255,0.45)', lineHeight: 1.6 }}>
                Edit the agreements customers must accept at checkout. Written in Markdown — use <code style={{ color: 'rgba(255,255,255,0.7)' }}>#</code> for the title, <code style={{ color: 'rgba(255,255,255,0.7)' }}>##</code> for section headings, and <code style={{ color: 'rgba(255,255,255,0.7)' }}>-</code> for bullet points. Changes go live immediately after saving.
              </p>
            </div>

            {legalLoading ? (
              <div style={{ color: 'rgba(255,255,255,0.4)', fontSize: 13 }}>Loading…</div>
            ) : (
              ([['set', 'Individual Set Agreement', legalSet, setLegalSet, DEFAULT_SET_AGREEMENT],
                ['studio', 'Full Warehouse Agreement', legalStudio, setLegalStudio, DEFAULT_STUDIO_AGREEMENT]] as const).map(([which, title, value, setter, def]) => (
                <div key={which} style={{ marginBottom: 36 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 10 }}>
                    <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 13, fontWeight: 600, color: '#fff', letterSpacing: '0.02em' }}>{title}</div>
                    <a href={`/rental-agreement?type=${which}`} target="_blank" rel="noopener noreferrer" style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', textDecoration: 'underline' }}>View on site <ArrowUpRight /></a>
                    {value !== def && (
                      <button onClick={() => setter(def)} style={{ background: 'transparent', border: 'none', color: 'rgba(255,255,255,0.4)', fontSize: 11, cursor: 'pointer', textDecoration: 'underline' }}>Reset to default</button>
                    )}
                  </div>
                  <textarea
                    value={value}
                    onChange={e => (which === 'set' ? setLegalSet : setLegalStudio)(e.target.value)}
                    spellCheck
                    style={{ width: '100%', minHeight: 320, background: '#0d0d0d', border: '1px solid rgba(255,255,255,0.12)', color: '#e8e8e8', fontFamily: 'ui-monospace, monospace', fontSize: 12, lineHeight: 1.6, padding: 14, outline: 'none', resize: 'vertical', boxSizing: 'border-box' }}
                  />
                  <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: 10 }}>
                    <button disabled={legalSaving === which} onClick={() => saveLegal(which)} style={{ background: '#d4a843', border: 'none', padding: '8px 18px', cursor: 'pointer', fontSize: 11, fontWeight: 600, letterSpacing: '0.12em', color: '#000', opacity: legalSaving === which ? 0.6 : 1 }}>
                      {legalSaving === which ? 'SAVING…' : 'SAVE'}
                    </button>
                    {legalSaved === which && <span style={{ fontSize: 11, color: '#4ade80', letterSpacing: '0.1em' }}>SAVED ✓</span>}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* ── PROFILE ───────────────────────────────────────────────────── */}
        {view === 'profile' && (
          <div style={{ maxWidth: 600, paddingBottom: 80 }}>
            <div style={{ marginBottom: 40 }}>
              <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 28, letterSpacing: '0.05em', marginBottom: 8 }}>
                ACCOUNT
              </div>
              <p style={{ margin: 0, fontSize: 13, color: 'rgba(255,255,255,0.45)', lineHeight: 1.6 }}>
                Manage your admin profile and authentication settings.
              </p>
            </div>

            {/* ── Identity card ── */}
            <div style={{ background: '#0d0d0d', border: '1px solid rgba(255,255,255,0.08)', padding: '28px 32px', marginBottom: 2, display: 'flex', alignItems: 'center', gap: 24 }}>
              <div style={{ width: 56, height: 56, borderRadius: '50%', background: '#d4a843', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                <span style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 22, color: '#000', letterSpacing: '0.05em' }}>TT</span>
              </div>
              <div>
                <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 16, fontWeight: 600, color: '#fff', marginBottom: 4 }}>Teddy Tran</div>
                <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 13, color: 'rgba(255,255,255,0.45)', marginBottom: 8 }}>teddytran@madekulture.com</div>
                <span style={{ fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.12em', color: '#d4a843', background: 'rgba(212,168,67,0.1)', border: '1px solid rgba(212,168,67,0.25)', padding: '3px 10px' }}>STUDIO OWNER</span>
              </div>
            </div>

            {/* ── Auth methods ── */}
            <div style={{ background: '#0d0d0d', border: '1px solid rgba(255,255,255,0.08)', borderTop: 'none', padding: '24px 32px', marginBottom: 24 }}>
              <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 10, fontWeight: 500, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.35)', marginBottom: 16 }}>SIGN-IN METHODS</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <svg width="18" height="18" viewBox="0 0 24 24" style={{ flexShrink: 0 }}>
                    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                    <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"/>
                    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
                  </svg>
                  <div>
                    <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 13, color: '#fff' }}>Google</div>
                    <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 11, color: 'rgba(255,255,255,0.35)' }}>teddytran@madekulture.com</div>
                  </div>
                  <span style={{ marginLeft: 'auto', fontSize: 10, color: '#4ade80', letterSpacing: '0.1em' }}>ACTIVE</span>
                </div>
                <div style={{ height: 1, background: 'rgba(255,255,255,0.06)' }} />
                <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.4)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                    <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0110 0v4"/>
                  </svg>
                  <div>
                    <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 13, color: '#fff' }}>Password</div>
                    <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 11, color: 'rgba(255,255,255,0.35)' }}>Admin password set via environment</div>
                  </div>
                  <span style={{ marginLeft: 'auto', fontSize: 10, color: '#4ade80', letterSpacing: '0.1em' }}>ACTIVE</span>
                </div>
              </div>
            </div>

            {/* ── Change password ── */}
            <div style={{ background: '#0d0d0d', border: '1px solid rgba(255,255,255,0.08)', padding: '24px 32px', marginBottom: 2 }}>
              <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 10, fontWeight: 500, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.35)', marginBottom: 20 }}>CHANGE PASSWORD</div>

              {profilePwMsg && (
                <div style={{
                  marginBottom: 16, padding: '10px 14px', fontSize: 13, fontFamily: 'Inter, sans-serif',
                  background: profilePwMsg.type === 'success' ? 'rgba(74,222,128,0.08)' : 'rgba(255,107,107,0.08)',
                  border: `1px solid ${profilePwMsg.type === 'success' ? 'rgba(74,222,128,0.25)' : 'rgba(255,107,107,0.25)'}`,
                  color: profilePwMsg.type === 'success' ? '#4ade80' : '#ff6b6b',
                }}>
                  {profilePwMsg.text}
                </div>
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {/* Current password */}
                <div>
                  <label style={labelStyle}>CURRENT PASSWORD</label>
                  <div style={{ position: 'relative' }}>
                    <input
                      type={profileShowOld ? 'text' : 'password'}
                      value={profilePwOld}
                      onChange={e => setProfilePwOld(e.target.value)}
                      placeholder="Enter current password"
                      style={{ ...inputStyle, paddingRight: 44 }}
                    />
                    <button type="button" onClick={() => setProfileShowOld(v => !v)} tabIndex={-1}
                      style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', background: 'transparent', border: 'none', cursor: 'pointer', color: 'rgba(255,255,255,0.3)', padding: 4 }}>
                      {profileShowOld
                        ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
                        : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                      }
                    </button>
                  </div>
                </div>

                {/* New password */}
                <div>
                  <label style={labelStyle}>NEW PASSWORD</label>
                  <div style={{ position: 'relative' }}>
                    <input
                      type={profileShowNew ? 'text' : 'password'}
                      value={profilePwNew}
                      onChange={e => setProfilePwNew(e.target.value)}
                      placeholder="Enter new password"
                      style={{ ...inputStyle, paddingRight: 44 }}
                    />
                    <button type="button" onClick={() => setProfileShowNew(v => !v)} tabIndex={-1}
                      style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', background: 'transparent', border: 'none', cursor: 'pointer', color: 'rgba(255,255,255,0.3)', padding: 4 }}>
                      {profileShowNew
                        ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
                        : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                      }
                    </button>
                  </div>
                </div>

                {/* Confirm */}
                <div>
                  <label style={labelStyle}>CONFIRM NEW PASSWORD</label>
                  <input
                    type="password"
                    value={profilePwConfirm}
                    onChange={e => setProfilePwConfirm(e.target.value)}
                    placeholder="Repeat new password"
                    style={inputStyle}
                  />
                </div>

                <button
                  disabled={profilePwLoading || !profilePwOld || !profilePwNew || !profilePwConfirm}
                  onClick={async () => {
                    if (profilePwNew !== profilePwConfirm) {
                      setProfilePwMsg({ type: 'error', text: 'New passwords do not match.' }); return
                    }
                    if (profilePwNew.length < 8) {
                      setProfilePwMsg({ type: 'error', text: 'New password must be at least 8 characters.' }); return
                    }
                    setProfilePwLoading(true); setProfilePwMsg(null)
                    const res = await fetch('/api/admin/auth/change-password', {
                      method: 'POST',
                      headers: { 'content-type': 'application/json' },
                      body: JSON.stringify({ currentPassword: profilePwOld, newPassword: profilePwNew }),
                    })
                    const data = await res.json()
                    if (res.ok) {
                      setProfilePwMsg({ type: 'success', text: 'Password updated successfully. You\'ll use the new password on next login.' })
                      setProfilePwOld(''); setProfilePwNew(''); setProfilePwConfirm('')
                    } else {
                      setProfilePwMsg({ type: 'error', text: data.error || 'Failed to change password.' })
                    }
                    setProfilePwLoading(false)
                  }}
                  style={{
                    background: profilePwOld && profilePwNew && profilePwConfirm ? '#fff' : 'rgba(255,255,255,0.08)',
                    color: profilePwOld && profilePwNew && profilePwConfirm ? '#080808' : 'rgba(255,255,255,0.2)',
                    border: 'none', padding: '12px 24px', cursor: profilePwLoading ? 'default' : 'pointer',
                    fontFamily: 'Inter, sans-serif', fontSize: 11, fontWeight: 600, letterSpacing: '0.15em',
                    alignSelf: 'flex-start',
                  }}>
                  {profilePwLoading ? 'UPDATING...' : 'UPDATE PASSWORD'}
                </button>
              </div>
            </div>

            {/* ── Magic link / forgot ── */}
            <div style={{ background: '#0d0d0d', border: '1px solid rgba(255,255,255,0.08)', borderTop: 'none', padding: '20px 32px', marginBottom: 24 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
                <div>
                  <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 13, color: '#fff', marginBottom: 4 }}>Forgot your password?</div>
                  <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>Send a one-time sign-in link to teddytran@madekulture.com</div>
                </div>
                {profileMagicSent ? (
                  <span style={{ fontSize: 12, color: '#4ade80', whiteSpace: 'nowrap' }}>✓ Email sent</span>
                ) : (
                  <button
                    disabled={profileMagicLoading}
                    onClick={async () => {
                      setProfileMagicLoading(true)
                      await fetch('/api/admin/auth/magic', { method: 'POST' })
                      setProfileMagicSent(true)
                      setProfileMagicLoading(false)
                    }}
                    style={{
                      background: 'transparent', border: '1px solid rgba(255,255,255,0.2)', padding: '8px 18px',
                      cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.55)',
                      whiteSpace: 'nowrap', flexShrink: 0,
                    }}>
                    {profileMagicLoading ? 'SENDING...' : 'SEND LINK'}
                  </button>
                )}
              </div>
            </div>

          </div>
        )}

      </div>
      </div>{/* end main content */}

      {/* CUSTOMER DETAIL PANEL */}
      {custDetail && view === 'customers' && (
        <div style={{
          position: 'fixed', right: 0, top: 0, bottom: 0, width: 420,
          background: '#0d0d0d', borderLeft: '1px solid rgba(255,255,255,0.08)',
          overflowY: 'auto', zIndex: 100, padding: '28px 28px 40px',
          fontFamily: 'Inter, sans-serif',
        }}>
          {custDetailLoading ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'rgba(255,255,255,0.3)', fontSize: 13 }}>Loading…</div>
          ) : (
            <>
              {/* Header */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 24 }}>
                <div>
                  <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 20, letterSpacing: '0.05em' }}>
                    {custDetail.name || custDetail.email}
                  </div>
                  {(() => {
                    const statusColor: Record<string, string> = { vip: '#d4a843', warning: '#f97316', banned: '#ef4444', regular: 'rgba(255,255,255,0.25)' }
                    const s = custDetail.banned ? 'banned' : custDetail.status
                    return (
                      <span style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.1em', padding: '2px 8px', background: `${statusColor[s] ?? statusColor.regular}18`, color: statusColor[s] ?? statusColor.regular, border: `1px solid ${statusColor[s] ?? statusColor.regular}40`, marginTop: 4, display: 'inline-block' }}>
                        {s.toUpperCase()}
                      </span>
                    )
                  })()}
                </div>
                <button onClick={() => setCustDetail(null)} style={{ background: 'transparent', border: 'none', color: 'rgba(255,255,255,0.4)', cursor: 'pointer', fontSize: 20, lineHeight: 1 }}>&#x2715;</button>
              </div>

              {/* Info + Edit */}
              {custEditMode ? (
                <div style={{ background: 'rgba(255,255,255,0.04)', padding: '16px', marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {(['name', 'email', 'phone'] as const).map(field => (
                    <div key={field}>
                      <label style={labelStyle}>{field.toUpperCase()}</label>
                      <input value={custEditDraft[field]} onChange={e => setCustEditDraft(d => ({ ...d, [field]: e.target.value }))}
                        style={{ ...inputStyle, fontSize: 13, padding: '8px 12px' }} />
                    </div>
                  ))}
                  <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                    <button onClick={async () => {
                      setCustEditSaving(true)
                      const res = await fetch(`/api/admin/customers/${custDetail.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(custEditDraft) })
                      if (res.ok) {
                        const data = await res.json()
                        setCustDetail(d => d ? { ...d, ...data.customer } : d)
                        setCustList(list => list.map(c => c.id === custDetail.id ? { ...c, name: data.customer.name, email: data.customer.email, phone: data.customer.phone } : c))
                        setCustEditMode(false)
                        // An email change also moves the login and keeps the old
                        // address on file — refresh so ALSO EMAIL shows it.
                        if (data.customer.email !== custDetail.email) {
                          fetch(`/api/admin/customers/${custDetail.id}`).then(r => r.ok ? r.json() : null)
                            .then(d => { if (d?.customer?.altEmails) setCustDetail(x => x ? { ...x, altEmails: d.customer.altEmails } : x) }).catch(() => {})
                        }
                      } else {
                        const d = await res.json().catch(() => ({}))
                        window.alert(d.error || 'Could not save — nothing was changed.')
                      }
                      setCustEditSaving(false)
                    }} style={{ background: '#fff', border: 'none', padding: '8px 16px', cursor: 'pointer', fontSize: 11, fontWeight: 600, letterSpacing: '0.12em', color: '#000' }}>
                      {custEditSaving ? 'SAVING…' : 'SAVE'}
                    </button>
                    <button onClick={() => setCustEditMode(false)} style={{ background: 'transparent', border: '1px solid rgba(255,255,255,0.15)', padding: '8px 16px', cursor: 'pointer', fontSize: 11, color: 'rgba(255,255,255,0.5)' }}>CANCEL</button>
                  </div>
                </div>
              ) : (
                <div style={{ background: 'rgba(255,255,255,0.04)', padding: '14px 16px', marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {(custDetail.altNames ?? []).length > 0 && (
                    <Detail label="ALSO KNOWN AS" value={custDetail.altNames.join(', ')} />
                  )}
                  <Detail label="EMAIL" value={custDetail.email} />
                  {(custDetail.altEmails ?? []).length > 0 && (
                    <Detail label="ALSO EMAIL" value={custDetail.altEmails.join(', ')} />
                  )}
                  <Detail label="PHONE" value={custDetail.phone || '—'} />
                  {(custDetail.altPhones ?? []).length > 0 && (
                    <Detail label="ALSO PHONE" value={custDetail.altPhones.join(', ')} />
                  )}
                  <Detail label="WEBSITE ACCOUNT" value={(() => {
                    const a = custDetail.account
                    if (a === undefined || a === null) return 'Unknown (could not check)'
                    if (a === false) return 'No account, books as a guest'
                    const when = new Date(a.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Chicago' })
                    const how = a.provider === 'google' ? 'Google' : a.provider === 'apple' ? 'Apple' : 'email'
                    const other = a.email.toLowerCase() !== (custDetail.email ?? '').toLowerCase() ? ` under ${a.email}` : ''
                    return `Yes, joined ${when} (${how})${other}${a.confirmed ? '' : ' · email not confirmed yet'}`
                  })()} />
                  <Detail label="CUSTOMER SINCE" value={new Date(custDetail.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Chicago' })} />
                  <button onClick={() => { setCustEditDraft({ name: custDetail.name, email: custDetail.email, phone: custDetail.phone }); setCustEditMode(true) }}
                    style={{ marginTop: 4, background: 'transparent', border: '1px solid rgba(255,255,255,0.15)', padding: '7px 14px', cursor: 'pointer', fontSize: 11, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.45)', alignSelf: 'flex-start' }}>
                    EDIT INFO
                  </button>
                </div>
              )}

              {/* Status + Ban */}
              <div style={{ background: 'rgba(255,255,255,0.04)', padding: '14px 16px', marginBottom: 16 }}>
                <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.3)', marginBottom: 12 }}>STATUS</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
                  {(['regular', 'vip', 'warning'] as const).map(s => (
                    <button key={s} onClick={async () => {
                      const res = await fetch(`/api/admin/customers/${custDetail.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: s }) })
                      if (res.ok) {
                        setCustDetail(d => d ? { ...d, status: s } : d)
                        setCustList(list => list.map(c => c.id === custDetail.id ? { ...c, status: s } : c))
                      }
                    }} style={{
                      padding: '5px 12px', border: 'none', cursor: 'pointer', fontSize: 10, fontWeight: 600, letterSpacing: '0.1em',
                      background: custDetail.status === s && !custDetail.banned ? '#fff' : 'rgba(255,255,255,0.06)',
                      color: custDetail.status === s && !custDetail.banned ? '#000' : 'rgba(255,255,255,0.5)',
                    }}>{s.toUpperCase()}</button>
                  ))}
                </div>
                <button onClick={async () => {
                  const newBanned = !custDetail.banned
                  const res = await fetch(`/api/admin/customers/${custDetail.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ banned: newBanned }) })
                  if (res.ok) {
                    setCustDetail(d => d ? { ...d, banned: newBanned } : d)
                    setCustList(list => list.map(c => c.id === custDetail.id ? { ...c, banned: newBanned } : c))
                  }
                }} style={{
                  width: '100%', padding: '9px', border: custDetail.banned ? 'none' : '1px solid rgba(239,68,68,0.4)', cursor: 'pointer',
                  fontFamily: 'Inter, sans-serif', fontSize: 11, fontWeight: 600, letterSpacing: '0.12em',
                  background: custDetail.banned ? '#ef4444' : 'transparent',
                  color: custDetail.banned ? '#fff' : '#ef4444',
                }}>
                  {custDetail.banned ? '⊘ UNBAN CUSTOMER' : '⊘ BAN CUSTOMER'}
                </button>
              </div>

              {/* Custom Pricing */}
              {(() => {
                const ALL_SETS: { slug: string; label: string; standard: number }[] = [
                  { slug: 'set-a',         label: 'Set A',            standard: 40 },
                  { slug: 'set-b',         label: 'Set B',            standard: 40 },
                  { slug: 'set-c',         label: 'Set C',            standard: 40 },
                  { slug: 'set-d',         label: 'Set D',            standard: 40 },
                  { slug: 'concrete',      label: 'Concrete',         standard: 40 },
                  { slug: 'vintage',       label: 'Vintage',          standard: 40 },
                  { slug: 'cottage',       label: 'Cottage',          standard: 40 },
                  { slug: 'watering-hole', label: 'Watering Hole',    standard: 75 },
                  { slug: 'studio-one',    label: 'Studio One',       standard: 65 },
                ]
                const hasPricing = custDetail!.pricingOverrides != null
                const smallInput = { background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.1)', color: '#fff', fontFamily: 'Inter, sans-serif', fontSize: 13, padding: '6px 8px', width: '70px', outline: 'none' } as const
                return (
                  <div style={{ background: 'rgba(255,255,255,0.04)', padding: '14px 16px', marginBottom: 16 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                      <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.3)' }}>CUSTOM PRICING</div>
                      {hasPricing && (
                        <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: '0.1em', color: '#d4a843', background: 'rgba(212,168,67,0.12)', border: '1px solid rgba(212,168,67,0.3)', padding: '2px 8px' }}>ACTIVE</span>
                      )}
                    </div>

                    {/* Global rate */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                      <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)', width: 130, flexShrink: 0 }}>Global rate (all sets)</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>$</span>
                        <input type="number" min="0" placeholder="—" value={custPricingDraft.hourly_rate}
                          onChange={e => setCustPricingDraft(d => ({ ...d, hourly_rate: e.target.value }))}
                          style={smallInput} />
                        <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)' }}>/hr</span>
                      </div>
                    </div>

                    {/* Equipment discount */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
                      <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)', width: 130, flexShrink: 0 }}>Equipment discount</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <input type="number" min="0" max="100" placeholder="0" value={custPricingDraft.equipment_discount_percent}
                          onChange={e => setCustPricingDraft(d => ({ ...d, equipment_discount_percent: e.target.value }))}
                          style={smallInput} />
                        <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)' }}>% off</span>
                      </div>
                    </div>

                    {/* Per-set overrides */}
                    <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.2)', marginBottom: 8 }}>PER-SET OVERRIDE (overrides global)</div>
                    <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: '6px 12px', marginBottom: 14 }}>
                      {ALL_SETS.map(s => (
                        <div key={s.slug} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', width: 80, flexShrink: 0 }}>{s.label}</div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                            <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.25)' }}>$</span>
                            <input type="number" min="0"
                              placeholder={String(s.standard)}
                              value={custPricingDraft.sets[s.slug] ?? ''}
                              onChange={e => setCustPricingDraft(d => ({ ...d, sets: { ...d.sets, [s.slug]: e.target.value } }))}
                              style={{ ...smallInput, width: '54px' }} />
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Comp — no card required */}
                    <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', marginBottom: 14 }}>
                      <input type="checkbox" checked={custPricingDraft.comp_no_card}
                        onChange={e => setCustPricingDraft(d => ({ ...d, comp_no_card: e.target.checked }))}
                        style={{ width: 15, height: 15, accentColor: '#d4a843', marginTop: 1, flexShrink: 0 }} />
                      <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.55)', lineHeight: 1.5 }}>
                        Comp — no card required. When this customer&apos;s total comes to <strong style={{ color: '#fff' }}>$0</strong>, skip the credit-card step entirely (no card on file, so overages can&apos;t be auto-charged).
                      </span>
                    </label>

                    {/* Short-notice VIEW override — see near-term availability only */}
                    <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', marginBottom: 10 }}>
                      <input type="checkbox" checked={custPricingDraft.short_notice_view}
                        onChange={e => setCustPricingDraft(d => ({ ...d, short_notice_view: e.target.checked }))}
                        style={{ width: 15, height: 15, accentColor: '#d4a843', marginTop: 1, flexShrink: 0 }} />
                      <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.55)', lineHeight: 1.5 }}>
                        Allow short-notice <strong style={{ color: '#fff' }}>viewing</strong>. Lets this customer <em>see</em> availability inside the 48-hour window when logged in — but they still can&apos;t book it unless you also enable booking below.
                      </span>
                    </label>

                    {/* Short-notice BOOKING override */}
                    <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', marginBottom: 10 }}>
                      <input type="checkbox" checked={custPricingDraft.short_notice}
                        onChange={e => setCustPricingDraft(d => ({ ...d, short_notice: e.target.checked }))}
                        style={{ width: 15, height: 15, accentColor: '#d4a843', marginTop: 1, flexShrink: 0 }} />
                      <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.55)', lineHeight: 1.5 }}>
                        Allow short-notice <strong style={{ color: '#fff' }}>booking</strong>. Lets this customer <em>book</em> inside the 48-hour window — including same day — when logged in. (Booking also lets them see those slots.)
                      </span>
                    </label>
                    {custPricingDraft.short_notice && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '0 0 14px 23px' }}>
                        <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)' }}>Allow until</span>
                        <input type="date" value={custPricingDraft.short_notice_until}
                          onChange={e => setCustPricingDraft(d => ({ ...d, short_notice_until: e.target.value }))}
                          style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.12)', color: '#fff', fontFamily: 'Inter, sans-serif', fontSize: 12, padding: '6px 10px', outline: 'none' }} />
                        {custPricingDraft.short_notice_until
                          ? <button onClick={() => setCustPricingDraft(d => ({ ...d, short_notice_until: '' }))} style={{ background: 'transparent', border: 'none', color: 'rgba(255,255,255,0.4)', fontSize: 11, cursor: 'pointer', textDecoration: 'underline' }}>clear</button>
                          : <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)' }}>(optional — blank = until you turn it off)</span>}
                      </div>
                    )}

                    {/* Plus membership */}
                    {(() => {
                      const po: any = custDetail!.pricingOverrides || {}
                      const active = !!po.plus && (!po.plus_expires_at || Date.now() < new Date(po.plus_expires_at).getTime())
                      const expLabel = po.plus_expires_at ? new Date(po.plus_expires_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : null
                      return (
                        <div style={{ marginBottom: 14, padding: '12px 14px', border: `1px solid ${active ? 'rgba(212,168,67,0.4)' : 'rgba(255,255,255,0.1)'}`, borderRadius: 6, background: active ? 'rgba(212,168,67,0.06)' : 'transparent' }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: active ? 8 : 0 }}>
                            <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.06em', color: active ? '#e6c07a' : 'rgba(255,255,255,0.55)' }}>
                              PLUS MEMBERSHIP{active ? ' · ACTIVE' : ''}{active && po.plus_comp ? ' (COMP)' : ''}
                            </div>
                            {active
                              ? <div style={{ display: 'flex', gap: 6 }}>
                                  <button disabled={plusBusy} onClick={() => {
                                      const next = new Date(po.plus_expires_at ? Math.max(Date.now(), new Date(po.plus_expires_at).getTime()) : Date.now())
                                      next.setMonth(next.getMonth() + 12)
                                      const nextLabel = next.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                                      if (window.confirm(`Add 12 free months to this membership?\n\nEnds ${expLabel ?? 'now'} → ${nextLabel}. No charge; auto-renew stays as it is.`)) plusAction('grant', { months: 12 })
                                    }} style={{ background: 'transparent', border: '1px solid rgba(212,168,67,0.5)', color: '#e6c07a', fontSize: 10, fontWeight: 700, letterSpacing: '0.08em', padding: '5px 10px', cursor: 'pointer' }}>+12 MONTHS (GIFT)</button>
                                  <button disabled={plusBusy} onClick={() => plusAction('revoke')} style={{ background: 'transparent', border: '1px solid rgba(255,100,100,0.35)', color: '#ff8080', fontSize: 10, letterSpacing: '0.08em', padding: '5px 10px', cursor: 'pointer' }}>REVOKE</button>
                                </div>
                              : <div style={{ display: 'flex', gap: 6 }}>
                                  <button disabled={plusBusy || !!sellPlus?.loading} onClick={openSellPlus} style={{ background: '#d4a843', border: 'none', color: '#080808', fontSize: 10, fontWeight: 700, letterSpacing: '0.08em', padding: '6px 12px', cursor: 'pointer' }}>SELL · CHARGE CARD</button>
                                  <button disabled={plusBusy} onClick={() => plusAction('grant')} style={{ background: 'transparent', border: '1px solid rgba(212,168,67,0.5)', color: '#e6c07a', fontSize: 10, fontWeight: 700, letterSpacing: '0.08em', padding: '5px 10px', cursor: 'pointer' }}>GIFT (COMP)</button>
                                </div>}
                          </div>
                          {!active && sellPlus && (
                            <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid rgba(255,255,255,0.08)', fontSize: 12, color: 'rgba(255,255,255,0.75)' }}>
                              {sellPlus.loading && !sellPlus.cards.length ? 'Finding their card…' : (<>
                                {sellPlus.cards.length > 0 && !sellPlus.ok && (<>
                                  <div style={{ marginBottom: 8 }}>
                                    {sellPlus.cents != null && <>Price: <strong style={{ color: '#fff' }}>${(sellPlus.cents / 100).toFixed(0)}</strong>{sellPlus.isIntro ? ' (new-member intro)' : ' (standard)'} for 1 year</>}
                                  </div>
                                  <select value={sellPlus.cardId} onChange={e => setSellPlus(p => p && ({ ...p, cardId: e.target.value }))}
                                    style={{ width: '100%', background: '#111', color: '#fff', border: '1px solid rgba(255,255,255,0.2)', padding: '8px', fontSize: 12, marginBottom: 8, colorScheme: 'dark' }}>
                                    {sellPlus.cards.map(c => <option key={c.id} value={c.id} style={{ background: '#111', color: '#fff' }}>{c.brand} ···· {c.last4}{c.expMonth ? ` · exp ${c.expMonth}/${String(c.expYear).slice(-2)}` : ''}</option>)}
                                  </select>
                                  <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 11, color: 'rgba(255,255,255,0.6)', marginBottom: 10, cursor: 'pointer' }}>
                                    <input type="checkbox" checked={sellPlus.autoRenew} onChange={e => setSellPlus(p => p && ({ ...p, autoRenew: e.target.checked }))} />
                                    They agreed to auto-renew yearly on this card (leave off if you didn&apos;t ask)
                                  </label>
                                  <div style={{ display: 'flex', gap: 8 }}>
                                    <button disabled={sellPlus.loading || sellPlus.cents == null || !sellPlus.cardId} onClick={confirmSellPlus}
                                      style={{ background: '#d4a843', border: 'none', color: '#080808', fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', padding: '8px 12px', cursor: 'pointer' }}>
                                      {sellPlus.loading ? 'CHARGING…' : `CHARGE $${sellPlus.cents != null ? (sellPlus.cents / 100).toFixed(0) : '—'} & ACTIVATE`}
                                    </button>
                                    <button onClick={() => setSellPlus(null)} style={{ background: 'transparent', border: '1px solid rgba(255,255,255,0.2)', color: 'rgba(255,255,255,0.6)', fontSize: 11, padding: '8px 12px', cursor: 'pointer' }}>CANCEL</button>
                                  </div>
                                </>)}
                                {sellPlus.msg && <div role="status" style={{ marginTop: 8, color: sellPlus.ok ? '#7cdc96' : '#e6c07a', lineHeight: 1.5 }}>{sellPlus.msg}</div>}
                              </>)}
                            </div>
                          )}
                          {active && (
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                              <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.5)' }}>{expLabel ? `Renews/expires ${expLabel}` : 'No expiry'} · auto-renew {po.plus_auto_renew ? 'on' : 'off'}</span>
                              <button disabled={plusBusy} onClick={() => plusAction('autorenew', { autoRenew: !po.plus_auto_renew })} style={{ background: 'transparent', border: '1px solid rgba(255,255,255,0.2)', color: 'rgba(255,255,255,0.6)', fontSize: 10, letterSpacing: '0.06em', padding: '5px 10px', cursor: 'pointer' }}>{po.plus_auto_renew ? 'TURN OFF AUTO-RENEW' : 'TURN ON AUTO-RENEW'}</button>
                            </div>
                          )}
                          {active && (
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                              <span style={{ fontSize: 11, color: po.plus_renewal_suspended ? '#ff8080' : 'rgba(255,255,255,0.4)' }}>
                                {po.plus_renewal_suspended ? '⚠ Renewal suspended (abuse hold)' : 'Renewal in good standing'}
                              </span>
                              <button disabled={plusBusy} onClick={() => plusAction('suspend', { suspended: !po.plus_renewal_suspended })} style={{ background: 'transparent', border: `1px solid ${po.plus_renewal_suspended ? 'rgba(120,220,150,0.4)' : 'rgba(255,140,80,0.4)'}`, color: po.plus_renewal_suspended ? '#7cdc96' : '#ffb066', fontSize: 10, letterSpacing: '0.06em', padding: '5px 10px', cursor: 'pointer' }}>{po.plus_renewal_suspended ? 'LIFT SUSPENSION' : 'SUSPEND RENEWAL'}</button>
                            </div>
                          )}
                          <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.3)', marginTop: 8, lineHeight: 1.4 }}>Grants calendar view + short-notice request eligibility. Booking still needs your per-request approval.</div>
                        </div>
                      )
                    })()}

                    <div style={{ display: 'flex', gap: 8 }}>
                      <button disabled={custPricingSaving} onClick={async () => {
                        setCustPricingSaving(true)
                        const overrides: PricingOverrides = {}
                        if (custPricingDraft.hourly_rate !== '') overrides.hourly_rate = Number(custPricingDraft.hourly_rate)
                        if (custPricingDraft.equipment_discount_percent !== '') overrides.equipment_discount_percent = Number(custPricingDraft.equipment_discount_percent)
                        const sets: Record<string, number> = {}
                        Object.entries(custPricingDraft.sets).forEach(([k, v]) => { if (v !== '') sets[k] = Number(v) })
                        if (Object.keys(sets).length > 0) overrides.sets = sets
                        if (custPricingDraft.comp_no_card) overrides.comp_no_card = true
                        if (custPricingDraft.short_notice) {
                          overrides.short_notice = true
                          if (custPricingDraft.short_notice_until) overrides.short_notice_until = custPricingDraft.short_notice_until
                        }
                        if (custPricingDraft.short_notice_view) overrides.short_notice_view = true
                        // Preserve fields managed outside this panel (Plus membership + any
                        // active timed short-notice window) so a pricing save doesn't wipe them.
                        {
                          const existing: any = custDetail!.pricingOverrides || {}
                          for (const k of ['plus', 'plus_started_at', 'plus_expires_at', 'plus_auto_renew', 'plus_comp', 'short_notice_expires_at']) {
                            if (existing[k] !== undefined) (overrides as any)[k] = existing[k]
                          }
                        }
                        const payload = Object.keys(overrides).length > 0 ? overrides : null
                        const res = await fetch(`/api/admin/customers/${custDetail!.id}`, {
                          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ pricingOverrides: payload }),
                        })
                        if (res.ok) {
                          setCustDetail(d => d ? { ...d, pricingOverrides: payload } : d)
                          // Keep the list badge in sync without a reload.
                          const tags: string[] = []
                          if (payload && (payload.hourly_rate != null || (payload.sets && Object.keys(payload.sets).length) || payload.equipment_discount_percent)) tags.push('pricing')
                          if (payload?.comp_no_card) tags.push('comp')
                          if (payload?.short_notice || payload?.short_notice_view || payload?.short_notice_until) tags.push('short-notice')
                          setCustList(list => list.map(x => x.id === custDetail!.id ? { ...x, hasCustom: tags.length > 0, customTags: tags } : x))
                        }
                        setCustPricingSaving(false)
                      }} style={{ background: '#d4a843', border: 'none', padding: '7px 16px', cursor: 'pointer', fontSize: 11, fontWeight: 600, letterSpacing: '0.12em', color: '#000', opacity: custPricingSaving ? 0.6 : 1 }}>
                        {custPricingSaving ? 'SAVING…' : 'SAVE PRICING'}
                      </button>
                      {hasPricing && (
                        <button disabled={custPricingSaving} onClick={async () => {
                          setCustPricingSaving(true)
                          // Keep an active Plus membership even when clearing custom pricing.
                          const existingPo: any = custDetail!.pricingOverrides || {}
                          const keepPlus: any = {}
                          for (const k of ['plus', 'plus_started_at', 'plus_expires_at', 'plus_auto_renew', 'plus_comp']) { if (existingPo[k] !== undefined) keepPlus[k] = existingPo[k] }
                          const clearPayload = Object.keys(keepPlus).length ? keepPlus : null
                          const res = await fetch(`/api/admin/customers/${custDetail!.id}`, {
                            method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ pricingOverrides: clearPayload }),
                          })
                          if (res.ok) {
                            setCustDetail(d => d ? { ...d, pricingOverrides: clearPayload } : d)
                            setCustPricingDraft({ hourly_rate: '', equipment_discount_percent: '', sets: {}, comp_no_card: false, short_notice: false, short_notice_until: '', short_notice_view: false })
                            setCustList(list => list.map(x => x.id === custDetail!.id ? { ...x, hasCustom: false, customTags: [] } : x))
                          }
                          setCustPricingSaving(false)
                        }} style={{ background: 'transparent', border: '1px solid rgba(255,255,255,0.12)', padding: '7px 14px', cursor: 'pointer', fontSize: 11, fontWeight: 600, letterSpacing: '0.12em', color: 'rgba(255,255,255,0.4)' }}>
                          CLEAR
                        </button>
                      )}
                    </div>
                  </div>
                )
              })()}

              {/* Studio credit — balance, history, add/remove */}
              <CreditPanel customerId={custDetail.id} />

              {/* Account standing (migration 109) */}
              <div style={{ marginBottom: 16 }}><StandingPanel customerId={custDetail.id} /></div>

              {/* Notes */}
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.3)', marginBottom: 12 }}>NOTES</div>

                {/* Add note */}
                <div style={{ background: 'rgba(255,255,255,0.04)', padding: '12px 14px', marginBottom: 10 }}>
                  <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                    {(['general', 'vip', 'warning', 'ban'] as const).map(t => (
                      <button key={t} onClick={() => setCustNoteTag(t)} style={{
                        padding: '4px 10px', border: 'none', cursor: 'pointer', fontSize: 10, fontWeight: 600, letterSpacing: '0.1em',
                        background: custNoteTag === t ? '#fff' : 'rgba(255,255,255,0.06)',
                        color: custNoteTag === t ? '#000' : 'rgba(255,255,255,0.4)',
                      }}>{t.toUpperCase()}</button>
                    ))}
                  </div>
                  <textarea
                    placeholder="Add a note…"
                    value={custNoteText}
                    onChange={e => setCustNoteText(e.target.value)}
                    rows={2}
                    style={{ ...inputStyle, fontSize: 13, resize: 'none', marginBottom: 8 }}
                  />
                  <button onClick={async () => {
                    if (!custNoteText.trim()) return
                    setCustNoteAdding(true)
                    const res = await fetch(`/api/admin/customers/${custDetail.id}/notes`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ note: custNoteText, tag: custNoteTag }),
                    })
                    if (res.ok) {
                      const data = await res.json()
                      setCustDetail(d => d ? { ...d, notes: [data.note, ...d.notes] } : d)
                      setCustNoteText('')
                    }
                    setCustNoteAdding(false)
                  }} style={{ background: '#fff', border: 'none', padding: '7px 16px', cursor: 'pointer', fontSize: 11, fontWeight: 600, letterSpacing: '0.12em', color: '#000' }}>
                    {custNoteAdding ? 'ADDING…' : 'ADD NOTE'}
                  </button>
                </div>

                {/* Note list */}
                {custDetail.notes.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.25)', padding: '8px 0' }}>No notes yet</div>
                ) : custDetail.notes.map(n => {
                  const tagColor: Record<string, string> = { vip: '#d4a843', warning: '#f97316', ban: '#ef4444', general: 'rgba(255,255,255,0.3)' }
                  return (
                    <div key={n.id} style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', padding: '10px 12px', marginBottom: 6 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                        <span style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.1em', color: tagColor[n.tag] ?? tagColor.general }}>{n.tag.toUpperCase()}</span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.25)' }}>
                            {new Date(n.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                          </span>
                          <button onClick={async () => {
                            const res = await fetch(`/api/admin/customers/${custDetail.id}/notes/${n.id}`, { method: 'DELETE' })
                            if (res.ok) setCustDetail(d => d ? { ...d, notes: d.notes.filter(x => x.id !== n.id) } : d)
                          }} style={{ background: 'transparent', border: 'none', color: 'rgba(255,255,255,0.25)', cursor: 'pointer', fontSize: 14, lineHeight: 1, padding: 0 }}>&#x2715;</button>
                        </div>
                      </div>
                      <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.75)', lineHeight: 1.5 }}>{n.note}</div>
                    </div>
                  )
                })}
              </div>

              {/* Booking history */}
              <div>
                <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.3)', marginBottom: 12 }}>
                  BOOKING HISTORY ({custDetail.bookings.length})
                </div>
                {custDetail.bookings.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.25)' }}>No bookings</div>
                ) : custDetail.bookings.slice(0, 10).map((b: any) => (
                  <div key={b.id} style={{ padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <div style={{ fontSize: 13, color: '#fff', marginBottom: 2 }}>{b.sets?.name || 'Full Studio'}</div>
                      <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)' }}>{fmtDate(b.start_time)}</div>
                    </div>
                    <div style={{ textAlign: 'right' as const }}>
                      <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.7)', marginBottom: 2 }}>{moneyLabel(b)}</div>
                      <span style={{ fontSize: 10, color: b.status === 'confirmed' ? '#4ade80' : b.status === 'cancelled' ? '#ef4444' : 'rgba(255,255,255,0.35)', letterSpacing: '0.08em' }}>
                        {b.status.toUpperCase()}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* BOOKING DETAIL PANEL */}
      {/* TOUR DETAIL — same slide-in as a booking. Carries the approve/decline the
          text link gives you, so a tour can be settled without leaving the calendar. */}
      {detailTour && (() => {
        const t = detailTour
        const pending = t.status === 'pending'
        return (
        <div style={{
          position: 'fixed', right: 0, top: 0, bottom: 0, width: 380,
          background: '#0d0d0d', borderLeft: '1px solid rgba(255,255,255,0.08)',
          overflowY: 'auto', zIndex: 100, padding: '32px 28px',
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 20, letterSpacing: '0.05em', color: '#5eead4' }}>STUDIO TOUR</div>
            <button onClick={() => { setDetailTour(null); setTourMsg(null); setTourConfirmDecline(false) }}
              style={{ background: 'transparent', border: 'none', color: 'rgba(255,255,255,0.4)', cursor: 'pointer', fontSize: 20, lineHeight: 1 }}>
              &#x2715;
            </button>
          </div>
          <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.15em', color: pending ? '#ffb066' : '#4ade80', marginBottom: 26 }}>
            {pending ? 'AWAITING YOUR APPROVAL' : 'CONFIRMED · ON THE GOOGLE CALENDAR'}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            <Detail label="NAME"  value={t.name} />
            <Detail label="PHONE" value={t.phone} />
            <Detail label="EMAIL" value={t.email || '—'} />
            <Detail label="DATE"  value={fmtDate(t.start_time)} />
            <Detail label="TIME"  value={`${fmtTime(t.start_time)} – ${fmtTime(t.end_time)}`} />
            <Detail label="SLOT"  value={t.is_custom
              ? 'CUSTOM — the studio is not otherwise open, you would be opening it for them'
              : 'Inside an open window — a shoot is already booked then'} />
            {t.purpose && <Detail label="PLANNING TO SHOOT" value={t.purpose} />}
            <Detail label="REQUESTED" value={fmtDate(t.created_at)} />
          </div>

          {tourMsg && (
            <div style={{ marginTop: 22, fontFamily: 'Inter, sans-serif', fontSize: 12, lineHeight: 1.5, color: '#4ade80' }}>
              {tourMsg}
            </div>
          )}

          {pending && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 30 }}>
              <button onClick={() => decideTour(t, 'approve')} disabled={tourBusy}
                style={{ background: tourBusy ? 'rgba(255,255,255,0.5)' : '#fff', border: 'none', padding: '12px', cursor: tourBusy ? 'wait' : 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.15em', color: '#080808', fontWeight: 600 }}>
                {tourBusy ? 'WORKING…' : 'APPROVE TOUR'}
              </button>
              <button onClick={() => { if (tourConfirmDecline) { decideTour(t, 'decline') } else { setTourConfirmDecline(true) } }} disabled={tourBusy}
                style={{ background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.4)', padding: '12px', cursor: tourBusy ? 'wait' : 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.15em', color: '#f87171' }}>
                {tourConfirmDecline ? 'TAP AGAIN TO CONFIRM DECLINE' : 'DECLINE'}
              </button>
              <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 11, color: 'rgba(255,255,255,0.35)', lineHeight: 1.5 }}>
                Either way they get a text. Approving also puts it on the Google Calendar.
              </div>
            </div>
          )}

          <a href={`tel:${t.phone.replace(/[^0-9+]/g, '')}`}
            style={{ display: 'block', textAlign: 'center', marginTop: 16, padding: '12px', border: '1px solid rgba(255,255,255,0.15)', color: 'rgba(255,255,255,0.7)', textDecoration: 'none', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.15em' }}>
            CALL {t.phone}
          </a>
        </div>
        )
      })()}

      {detailBooking && (
        <div style={{
          position: 'fixed', right: 0, top: 0, bottom: 0, width: 380,
          background: '#0d0d0d', borderLeft: '1px solid rgba(255,255,255,0.08)',
          overflowY: 'auto', zIndex: 100, padding: '32px 28px',
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 28 }}>
            <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 20, letterSpacing: '0.05em' }}>BOOKING DETAIL</div>
            <button onClick={() => setDetailBooking(null)}
              style={{ background: 'transparent', border: 'none', color: 'rgba(255,255,255,0.4)', cursor: 'pointer', fontSize: 20, lineHeight: 1 }}>
              &#x2715;
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            <Detail label="CUSTOMER" value={detailBooking.customers?.name || '—'} />
            <Detail label="VISITS"   value={visitSummary(detailBooking)} />
            <Detail label="EMAIL"    value={detailBooking.customers?.email || '—'} />
            <Detail label="PHONE"    value={detailBooking.customers?.phone || '—'} />
            <Detail label="SET"      value={detailBooking.sets?.name || 'Full Studio Takeover'} />
            <Detail label="DATE"     value={fmtDate(detailBooking.start_time)} />
            <Detail label="TIME"     value={`${fmtTime(detailBooking.start_time)} – ${fmtTime(detailBooking.end_time)}`} />
            <Detail label="DURATION" value={fmtDuration(detailBooking.start_time, detailBooking.end_time)} />
            <Detail label="TOTAL"    value={moneyLabel(detailBooking)} />
            {/* 2026-10-24: the non-member surcharge was recorded (migration 100) but
                shown nowhere, so a guest-rate total looked like a member one.
                Only rows that actually paid it; NULL (pre-Sept rows) shows nothing. */}
            {Number(detailBooking.guest_surcharge_amount) > 0 && (
              <Detail label="GUEST RATE" value={`+$${Number(detailBooking.guest_surcharge_amount).toLocaleString()} · not signed in as a member when booked`} />
            )}
            <Detail label="STATUS"   value={detailBooking.status.toUpperCase()} />
            <Detail label="SOURCE"   value={detailBooking.source || '—'} />
            {detailBooking.notes && <Detail label="NOTES" value={detailBooking.notes} />}
            {detailBooking.square_payment_id && <Detail label="SQUARE PAYMENT ID" value={detailBooking.square_payment_id} mono />}
            {detailBooking.status !== 'cancelled' && (
              <div>
                <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 10, fontWeight: 500, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.35)', marginBottom: 6 }}>DOOR CODE</div>
                {detailCode?.id === detailBooking.id ? (
                  detailCode.front || detailCode.back ? (
                    <>
                      {detailCode.front && <div style={{ fontFamily: 'monospace', fontSize: 20, color: '#fff', letterSpacing: '0.16em' }}>{detailCode.front} <span style={{ fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.12em', color: 'rgba(255,255,255,0.4)' }}>FRONT</span></div>}
                      {detailCode.back && <div style={{ fontFamily: 'monospace', fontSize: 20, color: '#fff', letterSpacing: '0.16em', marginTop: 4 }}>{detailCode.back} <span style={{ fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.12em', color: 'rgba(255,255,255,0.4)' }}>BACK</span></div>}
                      <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                        <button onClick={() => handleSendDoorCode(detailBooking.id)} disabled={doorSending}
                          style={{ background: doorSending ? 'rgba(212,168,67,0.25)' : 'rgba(212,168,67,0.9)', border: 'none', color: '#0b0b0d', padding: '9px 14px', cursor: doorSending ? 'wait' : 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.12em', fontWeight: 700 }}>
                          {doorSending ? 'SENDING...' : 'TEXT IT TO THEM'}
                        </button>
                        <button onClick={() => setDetailCode(null)}
                          style={{ background: 'transparent', border: '1px solid rgba(255,255,255,0.2)', color: 'rgba(255,255,255,0.7)', padding: '9px 14px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.12em' }}>
                          HIDE
                        </button>
                      </div>
                      {doorSendMsg && <div style={{ fontSize: 11, marginTop: 8, lineHeight: 1.5, color: doorSendMsg.ok ? '#4ade80' : '#fbbf24' }}>{doorSendMsg.text}</div>}
                    </>
                  ) : (
                    <div style={{ fontFamily: 'Inter, sans-serif', fontSize: 13, color: 'rgba(255,255,255,0.6)' }}>No door code on this booking.</div>
                  )
                ) : (
                  <button onClick={() => showDetailCode(detailBooking.id)} disabled={detailCodeBusy}
                    style={{ background: 'transparent', border: '1px solid rgba(212,168,67,0.5)', color: '#e6c07a', padding: '8px 14px', cursor: detailCodeBusy ? 'wait' : 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.12em' }}>
                    {detailCodeBusy ? 'LOADING...' : 'SHOW'}
                  </button>
                )}
                {detailCodeErr && <div style={{ fontSize: 11, marginTop: 6, color: '#fbbf24' }}>{detailCodeErr}</div>}
              </div>
            )}
          </div>

          {/* ACTIONS — grouped by what you're doing (2026-11-08). Same buttons,
              same handlers as before; only order, grouping and colour changed.
              PARTY SIZE stays its own button, NOT part of EDIT BOOKING: "change
              the time" must never gain the power to move money (2026-08-09 $32.50
              bug). RESEND CONFIRMATION sends one email only — no door code re-mint. */}
          {(() => {
            const b = detailBooking
            const live = b.status !== 'cancelled'
            const showCheckin = live && !!b.customers?.phone && new Date(b.end_time).getTime() > Date.now()
            const showResend = live && !!b.customers?.email
            const over = live && b.sets?.name ? overrunMinutes(b) : 0
            const showOvertime = live && !!b.sets?.name
            const showPlus = !!b.customer_id && !b.plus
            return (
              <div style={{ marginTop: 28 }}>
                {live && (
                  <>
                    <ActLabel>BOOKING</ActLabel>
                    <div style={actGroup}>
                      <button onClick={() => openEdit(b)} style={actStyle('primary', true)}>EDIT BOOKING</button>
                      <button onClick={() => setAddSetFor(b)} style={actStyle('plain')}>+ ADD A SET</button>
                      <button onClick={() => setGuestsFor(b)} style={actStyle('plain')}>
                        {b.guest_count != null ? `PARTY SIZE \u00b7 ${b.guest_count}` : 'SET PARTY SIZE'}
                      </button>
                    </div>
                  </>
                )}

                {(live || showPlus) && (
                  <>
                    <ActLabel>MONEY</ActLabel>
                    <div style={actGroup}>
                      {live && <button onClick={() => setAddChargeFor(b)} style={actStyle('money', true)}>+ ADD CHARGE (GEAR / FEES)</button>}
                      {showOvertime && (
                        <button onClick={() => setOvertimeFor(b)} style={actStyle('money', !showPlus || over > 0)}>
                          {over > 0 ? `CHARGE OVERTIME \u00b7 RAN ${over} MIN OVER` : 'CHARGE OVERTIME'}
                        </button>
                      )}
                      {/* 2026-10-14: sell Plus to the person on this booking — opens
                          their customer card with the SELL panel already open. */}
                      {showPlus && (
                        <button onClick={() => { const id = b.customer_id!; setDetailBooking(null); setView('customers'); setPendingSellFor(id); fetchCustomerDetail(id) }}
                          style={actStyle('money', !showOvertime || over > 0)}>
                          {'\u2605 SELL PLUS'}
                        </button>
                      )}
                      {b.status === 'no_show' && (
                        <button onClick={() => approveNoShowCredit(b.id)} disabled={noShowBusy === b.id} style={{ ...actStyle('money', true), fontWeight: 600 }}>
                          {noShowBusy === b.id ? 'ADDING CREDIT\u2026' : 'APPROVE PLUS CREDIT'}
                        </button>
                      )}
                    </div>
                  </>
                )}

                {(b.customers?.phone || showResend) && (
                  <>
                    <ActLabel>CONTACT</ActLabel>
                    <div style={actGroup}>
                      {b.customers?.phone && (
                        <button onClick={() => window.open(`sms:${b.customers?.phone}`, '_blank')} style={actStyle('plain', !showCheckin)}>TEXT CUSTOMER</button>
                      )}
                      {showCheckin && (
                        <button onClick={() => handleTextCheckin(b.id)} disabled={resending === b.id} style={actStyle('plain')}>
                          {resending === b.id ? 'SENDING\u2026' : 'CHECK-IN LINK'}
                        </button>
                      )}
                      {showResend && (
                        <button onClick={() => handleResendConfirmation(b.id)} disabled={resending === b.id} style={actStyle('plain', true)}>
                          {resending === b.id ? 'SENDING\u2026' : 'RESEND CONFIRMATION EMAIL'}
                        </button>
                      )}
                    </div>
                    {resendMsg?.id === b.id && (
                      <div style={{ fontSize: 11, lineHeight: 1.6, padding: '8px 2px 0', color: resendMsg.ok ? '#4ade80' : '#fbbf24' }}>
                        {resendMsg.text}
                      </div>
                    )}
                  </>
                )}

                {b.customer_id && (
                  <div style={{ marginTop: 22 }}>
                    <StandingPanel customerId={b.customer_id} bookingId={b.id} />
                  </div>
                )}

                {live && (
                  <div style={{ ...actGroup, marginTop: 36, paddingTop: 18, borderTop: '1px solid rgba(255,100,100,0.15)' }}>
                    {b.status !== 'no_show' && (
                      <button onClick={() => markNoShow(b.id)} disabled={noShowBusy === b.id} style={actStyle('danger')}>
                        {noShowBusy === b.id ? '\u2026' : 'MARK NO-SHOW'}
                      </button>
                    )}
                    <button onClick={() => handleCancel(b.id)} disabled={cancelling === b.id} style={actStyle('danger', b.status === 'no_show')}>
                      {cancelling === b.id ? 'CANCELLING\u2026' : 'CANCEL BOOKING'}
                    </button>
                  </div>
                )}
              </div>
            )
          })()}
        </div>
      )}

      {/* EDIT BOOKING MODAL */}
      {editBooking && (
        <div onClick={(e) => { if (e.target === e.currentTarget && !editAction) setEditBooking(null) }}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <div style={{ background: '#111', border: '1px solid rgba(255,255,255,0.12)', width: '100%', maxWidth: 560, maxHeight: 'calc(90 * var(--svh))', overflowY: 'auto', padding: 36 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 28 }}>
              <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 22, letterSpacing: '0.05em' }}>EDIT BOOKING</div>
              <button onClick={() => { if (!editAction) setEditBooking(null) }}
                style={{ background: 'transparent', border: 'none', color: 'rgba(255,255,255,0.4)', cursor: 'pointer', fontSize: 20 }}>
                &#x2715;
              </button>
            </div>

            <div style={{ background: 'rgba(255,255,255,0.04)', padding: '14px 16px', marginBottom: 24, display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 12 }}>
              <Detail label="CUSTOMER"       value={editBooking.customers?.name || '—'} />
              <Detail label="EMAIL"          value={editBooking.customers?.email || '—'} />
              <Detail label="PHONE"          value={editBooking.customers?.phone || '—'} />
              <Detail label="ORIGINAL TOTAL" value={`$${editBooking.total_amount?.toLocaleString()}`} />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <Field label="SET">
                <select value={editState.setName} onChange={e => setEditState(s => ({ ...s, setName: e.target.value }))}
                  style={{ ...inputStyle, appearance: 'none' as const }}>
                  {CAL_SETS.map(n => <option key={n} value={n} style={{ background: '#111' }}>{n}</option>)}
                  <option value={'Full Studio Takeover'} style={{ background: '#111' }}>Full Studio Takeover (whole warehouse)</option>
                </select>
              </Field>

              <Field label="DATE">
                <input type="date" value={editState.date} onChange={e => setEditState(s => ({ ...s, date: e.target.value }))}
                  style={{ ...inputStyle, colorScheme: 'dark' as const }} />
              </Field>

              <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 16 }}>
                <Field label="START TIME">
                  <select value={editState.startHour} onChange={e => setEditState(s => ({ ...s, startHour: Number(e.target.value) }))}
                    style={{ ...inputStyle, appearance: 'none' as const }}>
                    {editSlots.map(h => <option key={h} value={h} style={{ background: '#111' }}>{fmt12(h)}</option>)}
                  </select>
                </Field>
                <Field label="END TIME">
                  <select value={editState.endHour} onChange={e => setEditState(s => ({ ...s, endHour: Number(e.target.value) }))}
                    style={{ ...inputStyle, appearance: 'none' as const }}>
                    {editEndSlots.map(h => (
                      <option key={h} value={h} style={{ background: '#111' }}>
                        {fmt12(h)}{h <= editState.startHour ? ' (next day)' : ''}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: -8 }}>
                <input type="checkbox" id="edit-anytime" checked={editAnyTime}
                  onChange={e => {
                    const on = e.target.checked
                    setEditAnyTime(on)
                    if (!on) setEditState(s => {
                      let start = clampToBusiness(s.startHour)
                      let end   = clampToBusiness(s.endHour)
                      if (end <= start) { start = Math.min(start, 21); end = Math.min(22, start + 1) }
                      return { ...s, startHour: start, endHour: end }
                    })
                  }} />
                <label htmlFor="edit-anytime" style={{ ...labelStyle, marginBottom: 0, cursor: 'pointer' }}>
                  OFF-HOURS TIME (FULL 24 HOURS)
                </label>
              </div>

              {editOvernight && (
                <div style={{ fontSize: 11, color: '#e6c07a', marginTop: -8, lineHeight: 1.5 }}>
                  Overnight &mdash; runs to {fmt12(editState.endHour)} on {shortDayLabel(addDays(editState.date, 1))} ({editDuration} hrs).
                </div>
              )}

              <Field label="NOTES">
                <textarea value={editState.notes} onChange={e => setEditState(s => ({ ...s, notes: e.target.value }))}
                  rows={3} style={{ ...inputStyle, resize: 'none' as const }} />
              </Field>
            </div>

            <div style={{ background: 'rgba(255,255,255,0.04)', padding: 16, marginTop: 24 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.5)' }}>
                  {editState.setName} &times; {editDuration} hr{editDuration !== 1 ? 's' : ''} @ ${editRate}/hr
                </span>
                <span style={{ fontSize: 12, color: '#fff' }}>${editNewTotal}</span>
              </div>
              {editDiff !== 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                  <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.35)' }}>WAS &mdash; SET TIME AS BOOKED</span>
                  <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.35)' }}>${editOrigTotal}</span>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: 8 }}>
                <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.5)' }}>DIFFERENCE</span>
                <span style={{ fontSize: 14, fontWeight: 600, color: editDiff > 0 ? '#4ade80' : editDiff < 0 ? '#ff6b6b' : 'rgba(255,255,255,0.4)' }}>
                  {editDiff > 0 ? `+$${editDiff.toFixed(2)}` : editDiff < 0 ? `-$${Math.abs(editDiff).toFixed(2)}` : 'No change'}
                </span>
              </div>
              {editDiff !== 0 && (
                <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)', marginTop: 10, lineHeight: 1.5 }}>
                  SAVE ONLY changes the time &mdash; the booking keeps its recorded
                  ${(editBooking.total_amount || 0).toFixed(2)}. Use a payment button to move money.
                </div>
              )}
            </div>

            {editCards.length > 0 && editDiff > 0 && (
              <div style={{ marginTop: 16 }}>
                <label style={labelStyle}>CARD ON FILE</label>
                <select value={editCard?.id || ''} onChange={e => setEditCard(editCards.find(c => c.id === e.target.value) || null)}
                  style={{ ...inputStyle, appearance: 'none' as const }}>
                  {editCards.map(c => (
                    <option key={c.id} value={c.id} style={{ background: '#111' }}>{cardLabel(c)}</option>
                  ))}
                </select>
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 16 }}>
              <input type="checkbox" id="edit-sms" checked={editState.sendSms}
                onChange={e => setEditState(s => ({ ...s, sendSms: e.target.checked }))} />
              <label htmlFor="edit-sms" style={{ ...labelStyle, marginBottom: 0, cursor: 'pointer' }}>
                NOTIFY CUSTOMER VIA SMS
              </label>
            </div>

            {editSmsStatus && (
              <div style={{ fontSize: 11, marginTop: 6, marginLeft: 28, color: editSmsStatus === 'sent' ? '#4ade80' : '#fbbf24' }}>
                {editSmsStatus === 'sent' ? '✓ SMS sent' : `SMS failed: ${editSmsStatus}`}
              </div>
            )}

            {editChargeSuccess && (
              <div style={{ background: 'rgba(74,222,128,0.1)', border: '1px solid rgba(74,222,128,0.3)', padding: '12px 16px', marginTop: 16, textAlign: 'center' }}>
                <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 16, color: '#4ade80', letterSpacing: '0.05em' }}>
                  PAYMENT CHARGED SUCCESSFULLY
                </div>
              </div>
            )}

            {editPayLink && (
              <div style={{ background: 'rgba(74,222,128,0.08)', border: '1px solid rgba(74,222,128,0.2)', padding: '12px 16px', marginTop: 16 }}>
                <div style={{ fontSize: 11, color: '#4ade80', letterSpacing: '0.1em', marginBottom: 8 }}>PAYMENT LINK CREATED</div>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <span style={{ fontSize: 12, color: '#fff', wordBreak: 'break-all', flex: 1 }}>{editPayLink}</span>
                  <button onClick={() => { navigator.clipboard.writeText(editPayLink); setEditCopied(true); setTimeout(() => setEditCopied(false), 2000) }}
                    style={{ background: '#4ade80', border: 'none', padding: '6px 12px', cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 10, letterSpacing: '0.1em', color: '#080808', flexShrink: 0 }}>
                    {editCopied ? 'COPIED' : 'COPY'}
                  </button>
                </div>
              </div>
            )}

            {textConfirmMsg && (
              <div style={{ background: 'rgba(212,168,67,0.1)', border: '1px solid rgba(212,168,67,0.35)', padding: '12px 16px', marginTop: 16, fontSize: 12, color: '#e6c07a', lineHeight: 1.6 }}>
                {textConfirmMsg}
              </div>
            )}

            {editDoorCode && (
              <div style={{ background: 'rgba(212,168,67,0.1)', border: '1px solid rgba(212,168,67,0.35)', padding: '14px 16px', marginTop: 16 }}>
                <div style={{ fontSize: 11, color: '#e6c07a', letterSpacing: '0.1em', marginBottom: 8 }}>NEW DOOR CODE &mdash; SEND THIS TO THEM</div>
                {editDoorCode.front && (
                  <div style={{ fontFamily: 'monospace', fontSize: 26, color: '#fff', letterSpacing: '0.18em' }}>{editDoorCode.front}</div>
                )}
                {editDoorCode.back && (
                  <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.7)', marginTop: 6 }}>
                    Back door: <span style={{ fontFamily: 'monospace', letterSpacing: '0.14em', color: '#fff' }}>{editDoorCode.back}</span>
                  </div>
                )}
                <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.55)', marginTop: 8, lineHeight: 1.5 }}>
                  Texted to you as well, so you can forward it. Their old code stops working at the original end time.
                  {!doorSendMsg && ' The customer has not been notified.'}
                </div>
                {/* One tap instead of forwarding by hand. The code still goes to
                    Teddy first BY DESIGN — a code changing silently under someone
                    is worse than one arriving late — but "forward it yourself" is
                    the step that gets dropped at 9pm, and the cost of dropping it
                    is a guest at a locked door. */}
                <button onClick={() => editBooking && handleSendDoorCode(editBooking.id)} disabled={doorSending}
                  style={{ marginTop: 12, width: '100%', background: doorSending ? 'rgba(212,168,67,0.25)' : 'rgba(212,168,67,0.9)', border: 'none', color: '#0b0b0d', padding: '11px', cursor: doorSending ? 'wait' : 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.12em', fontWeight: 700 }}>
                  {doorSending ? 'SENDING...' : 'SEND THIS CODE TO THE CUSTOMER'}
                </button>
                {doorSendMsg && (
                  <div style={{ fontSize: 11, marginTop: 8, lineHeight: 1.5, color: doorSendMsg.ok ? '#4ade80' : '#fbbf24' }}>
                    {doorSendMsg.text}
                  </div>
                )}
              </div>
            )}

            {editError && (
              <div style={{ color: '#ff6b6b', fontSize: 12, marginTop: 12 }}>{editError}</div>
            )}
            {editOverridable && (
              <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginTop: 10, fontSize: 12, color: 'rgba(255,255,255,0.75)', cursor: 'pointer', lineHeight: 1.5 }}>
                <input type="checkbox" checked={editShareFloor} onChange={e => setEditShareFloor(e.target.checked)} style={{ marginTop: 2 }} />
                <span>The buyout customer agreed to share the floor with those bookings — save anyway. Then press the button again.</span>
              </label>
            )}

            <div style={{ display: 'flex', gap: 10, marginTop: 24, flexWrap: 'wrap' as const }}>
              <button onClick={handleEditSave} disabled={!!editAction}
                style={{ flex: 1, minWidth: 120, background: editAction === 'save' ? 'rgba(255,255,255,0.5)' : 'rgba(255,255,255,0.15)', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', padding: '12px', cursor: editAction ? 'wait' : 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.12em' }}>
                {editAction === 'save' ? 'SAVING...' : 'SAVE ONLY'}
              </button>
              {editIsPureExtension && (
                <button onClick={handleEditTextConfirm} disabled={!!editAction}
                  style={{ flex: 1, minWidth: 160, background: editAction === 'text' ? 'rgba(212,168,67,0.4)' : 'linear-gradient(135deg, #d7c08b, #9c8250)', border: 'none', color: '#0b0b0d', padding: '12px', cursor: editAction ? 'wait' : 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.12em', fontWeight: 700 }}>
                  {/* Labelled by DURATION, not dollars: the confirm flow prices from
                      lib/extensions (which honours per-customer rate overrides), while
                      editDiff is this modal's own SET_RATES arithmetic. On a discounted
                      booking the two disagree — so promise the time, and report the real
                      amount from the response. */}
                  {editAction === 'text' ? 'SENDING...' : `TEXT TO CONFIRM +${editAddedHours < 1 ? `${Math.round(editAddedHours * 60)} MIN` : `${editAddedHours} HR`}`}
                </button>
              )}
              {editDiff > 0 && (
                <>
                  <button onClick={handleEditLink} disabled={!!editAction}
                    style={{ flex: 1, minWidth: 160, background: editAction === 'link' ? 'rgba(255,255,255,0.5)' : '#fff', border: 'none', color: '#080808', padding: '12px', cursor: editAction ? 'wait' : 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.12em', fontWeight: 600 }}>
                    {editAction === 'link' ? 'CREATING...' : `SEND LINK +$${editDiff.toFixed(2)}`}
                  </button>
                  {editCards.length > 0 && editCard && (
                    <button onClick={handleEditCharge} disabled={!!editAction}
                      style={{ flex: 1, minWidth: 160, background: editAction === 'charge' ? 'rgba(74,222,128,0.5)' : 'rgba(74,222,128,0.15)', border: '1px solid rgba(74,222,128,0.3)', color: '#4ade80', padding: '12px', cursor: editAction ? 'wait' : 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.12em' }}>
                      {editAction === 'charge' ? 'CHARGING...' : `CHARGE ${editCard.brand?.replace('_', ' ')} ****${editCard.last4} +$${editDiff.toFixed(2)}`}
                    </button>
                  )}
                  {/* Always available: charge a card keyed in on the spot (no card on file needed). */}
                  <button onClick={openEditManualCharge} disabled={!!editAction}
                    style={{ flex: 1, minWidth: 160, background: 'rgba(74,222,128,0.15)', border: '1px solid rgba(74,222,128,0.3)', color: '#4ade80', padding: '12px', cursor: editAction ? 'wait' : 'pointer', fontFamily: 'Inter, sans-serif', fontSize: 11, letterSpacing: '0.12em' }}>
                    {editCards.length > 0 && editCard ? 'DIFFERENT CARD' : `CHARGE CARD +$${editDiff.toFixed(2)}`}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ADD ANOTHER SET */}
      {addSetFor && (
        <AddSetModal
          booking={addSetFor as any}
          sets={SETS.filter(s => s.id !== 'studio').map(s => ({ name: s.name, rate: SET_RATES[s.name] ?? 40 }))}
          defaultDate={localDateStr(addSetFor.start_time)}
          onClose={() => setAddSetFor(null)}
          onSuccess={() => { setAddSetFor(null); setDetailBooking(null); fetchBookings() }}
        />
      )}

      {/* ADD CHARGE (equipment / one-off fees) */}
      {addChargeFor && (
        <AddChargeModal
          booking={addChargeFor as any}
          onClose={() => setAddChargeFor(null)}
          onSuccess={() => { setAddChargeFor(null); setDetailBooking(null); fetchBookings() }}
        />
      )}

      {/* CHARGE OVERTIME — a session that ran past its booked end time.
          ⚠️ rate is the EFFECTIVE rate: a guest who runs over is billed at the
          rate they booked at, not the member rate. Same reasoning as the
          extension paths — see lib/guest-rate.ts. */}
      {overtimeFor && (
        <OvertimeModal
          booking={overtimeFor as any}
          // Overtime is real money on the customer's card, so it honours their
          // negotiated rate (pricing_overrides) — same rule the server uses for
          // EXTEND. effectiveRateFor stays override-free on purpose (editDiff).
          rate={effectiveHourlyRate(overtimeFor.sets?.name ?? '', (overtimeFor as any).customers?.pricing_overrides, overtimeFor as any) || effectiveRateFor(overtimeFor.sets?.name ?? '', overtimeFor, SET_RATES)}
          onClose={() => setOvertimeFor(null)}
          onSuccess={() => {
            const ob = overtimeFor
            setOvertimeFor(null); setDetailBooking(null); fetchBookings()
            if (ob?.id) setIncidentPrompt({ bookingId: ob.id, category: 'overtime', name: ob.customers?.name })
          }}
        />
      )}

      {incidentPrompt && (
        <QuickIncidentPrompt bookingId={incidentPrompt.bookingId} category={incidentPrompt.category}
          feeCents={incidentPrompt.feeCents} customerName={incidentPrompt.name} onClose={() => { setIncidentPrompt(null); fetchBookings(true) }} />
      )}

      {/* PARTY SIZE — guest_count + the fee difference (refund / credit / charge) */}
      {guestsFor && (
        <GuestCountModal
          booking={guestsFor as any}
          onClose={() => setGuestsFor(null)}
          onSuccess={() => { setDetailBooking(null); fetchBookings() }}
        />
      )}

      {/* MANUAL KEYED-IN CARD CHARGE */}
      {chargeCardFor && (
        <AdminCardCharge
          amount={chargeCardFor.amount}
          title={chargeCardFor.title}
          description={chargeCardFor.description}
          bookingId={chargeCardFor.bookingId}
          newTotal={chargeCardFor.newTotal}
          customerId={chargeCardFor.customerId}
          customerEmail={chargeCardFor.email}
          customerPhone={chargeCardFor.phone}
          customerName={chargeCardFor.name}
          onClose={async () => {
            const snap = chargeCardFor.revertTo
            setChargeCardFor(null)
            if (snap) { const ok = await revertEdit(snap); setEditError('Card window closed without paying.' + revertMsg(ok)) }
          }}
          onSuccess={() => {
            setChargeCardFor(null)
            setEditBooking(null)
            fetchBookings()
          }}
        />
      )}

      {/* MANUAL BOOKING MODAL */}
      {showManual && (
        <div onClick={handleBackdropClick}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <div style={{ background: '#111', border: '1px solid rgba(255,255,255,0.12)', width: '100%', maxWidth: 560, maxHeight: 'calc(90 * var(--svh))', overflowY: 'auto', padding: 36 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 28 }}>
              <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 22, letterSpacing: '0.05em' }}>MANUAL BOOKING</div>
              <button onClick={closeModal}
                style={{ background: 'transparent', border: 'none', color: 'rgba(255,255,255,0.4)', cursor: 'pointer', fontSize: 20 }}>
                &#x2715;
              </button>
            </div>

            {submitSuccess ? (
              <div style={{ textAlign: 'center', padding: '40px 0' }}>
                <div style={{ fontFamily: 'Bebas Neue, sans-serif', fontSize: 28, color: '#4ade80', letterSpacing: '0.05em' }}>BOOKING ADDED</div>
              </div>
            ) : (
              <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
                <div style={{ position: 'relative' }}>
                  <label style={labelStyle}>SEARCH EXISTING CUSTOMER</label>
                  {selectedCustomer ? (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', background: 'rgba(74,222,128,0.08)', border: '1px solid rgba(74,222,128,0.2)' }}>
                      <div>
                        <div style={{ fontSize: 13, color: '#fff', marginBottom: 2 }}>{selectedCustomer.name}</div>
                        <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>{selectedCustomer.email}</div>
                        {selectedCustomer.hasCardOnFile && <div style={{ fontSize: 10, color: '#4ade80', marginTop: 4 }}>Card on file</div>}
                      </div>
                      <button type="button" onClick={clearCustomer}
                        style={{ background: 'transparent', border: 'none', color: 'rgba(255,255,255,0.4)', cursor: 'pointer', fontSize: 16 }}>
                        &#x2715;
                      </button>
                    </div>
                  ) : (
                    <>
                      <input type="text" value={searchQuery} onChange={e => setSearchQuery(e.target.value)}
                        placeholder="Search by name, email, or phone..."
                        style={{ ...inputStyle, paddingRight: searching ? 36 : 14 }} />
                      {searching && <div style={{ position: 'absolute', right: 10, top: 38, fontSize: 11, color: 'rgba(255,255,255,0.3)' }}>...</div>}
                      {searchResults.length > 0 && (
                        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: '#1a1a1a', border: '1px solid rgba(255,255,255,0.12)', zIndex: 50, maxHeight: 200, overflowY: 'auto' }}>
                          {searchResults.map(c => (
                            <div key={c.id} onClick={() => selectCustomer(c)}
                              style={{ padding: '12px 14px', cursor: 'pointer', borderBottom: '1px solid rgba(255,255,255,0.06)' }}
                              onMouseEnter={e => (e.currentTarget.style.background = 'rgba(255,255,255,0.04)')}
                              onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}>
                              <div style={{ fontSize: 13, color: '#fff' }}>{c.name}</div>
                              <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', marginTop: 2 }}>{c.email} &middot; {c.phone}</div>
                              {c.hasCardOnFile && <div style={{ fontSize: 10, color: '#4ade80', marginTop: 2 }}>Card on file</div>}
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>

                <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: 16, display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 16 }}>
                  <Field label="NAME">
                    <input required value={manual.name} onChange={e => setManual(m => ({ ...m, name: e.target.value }))} style={inputStyle} />
                  </Field>
                  <Field label="PHONE">
                    <input required value={manual.phone} onChange={e => setManual(m => ({ ...m, phone: e.target.value }))} style={inputStyle} />
                  </Field>
                </div>
                <Field label="EMAIL">
                  <input type="email" required value={manual.email} onChange={e => setManual(m => ({ ...m, email: e.target.value }))} style={inputStyle} />
                </Field>

                <Field label="SET">
                  <select value={manual.setSlug} onChange={e => setManual(m => ({ ...m, setSlug: e.target.value }))}
                    style={{ ...inputStyle, appearance: 'none' as const }}>
                    {SETS.map(s => <option key={s.id} value={s.id} style={{ background: '#111' }}>{s.name}</option>)}
                  </select>
                </Field>

                <Field label="DATE">
                  <input type="date" value={manual.date} onChange={e => setManual(m => ({ ...m, date: e.target.value }))}
                    style={{ ...inputStyle, colorScheme: 'dark' as const }} />
                </Field>

                <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 16 }}>
                  <Field label="START TIME">
                    <select value={manual.startHour} onChange={e => setManual(m => ({ ...m, startHour: Number(e.target.value) }))}
                      style={{ ...inputStyle, appearance: 'none' as const }}>
                      {manualSlots.map(h => <option key={h} value={h} style={{ background: '#111' }}>{fmt12(h)}</option>)}
                    </select>
                  </Field>
                  <Field label="END TIME">
                    <select value={manual.endHour} onChange={e => setManual(m => ({ ...m, endHour: Number(e.target.value) }))}
                      style={{ ...inputStyle, appearance: 'none' as const }}>
                      {manualEndSlots.map(h => (
                        <option key={h} value={h} style={{ background: '#111' }}>
                          {fmt12(h)}{h <= manual.startHour ? ' (next day)' : ''}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: -6 }}>
                  <input type="checkbox" id="manual-anytime" checked={manualAnyTime}
                    onChange={e => {
                      const on = e.target.checked
                      setManualAnyTime(on)
                      if (!on) setManual(m => {
                        let start = clampToBusiness(m.startHour)
                        let end   = clampToBusiness(m.endHour)
                        if (end <= start) { start = Math.min(start, 21); end = Math.min(22, start + 1) }
                        return { ...m, startHour: start, endHour: end }
                      })
                    }} />
                  <label htmlFor="manual-anytime" style={{ ...labelStyle, marginBottom: 0, cursor: 'pointer' }}>
                    OFF-HOURS TIME (FULL 24 HOURS)
                  </label>
                </div>

                {manual.endHour <= manual.startHour && (
                  <div style={{ fontSize: 11, color: '#e6c07a', marginTop: -6, lineHeight: 1.5 }}>
                    Overnight &mdash; runs to {fmt12(manual.endHour)} on {shortDayLabel(addDays(manual.date, 1))} ({spanHours(manual.startHour, manual.endHour)} hrs).
                  </div>
                )}

                <Field label="TOTAL AMOUNT ($)">
                  <input type="text" inputMode="decimal" value={manualTotalTyped ?? String(manualAutoTotal)}
                    onChange={e => setManualTotalTyped(e.target.value.replace(/[^\d.]/g, ''))} style={inputStyle} />
                  <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', marginTop: 6 }}>
                    {manualTotalTyped === null
                      ? (manualGuestAdd
                          ? `Auto: ${spanHours(manual.startHour, manual.endHour)} hr × $${manualRate + manualGuestAdd}/hr GUEST RATE ($${manualRate} + $${manualGuestAdd} guest surcharge, no website account). Type to override.`
                          : `Auto: ${spanHours(manual.startHour, manual.endHour)} hr × $${manualRate}/hr${manualMember.isMember ? ' MEMBER RATE' : manual.setSlug !== 'studio' && manual.email ? ' (couldn\'t check membership)' : ''}. Type to override.`)
                      : <>Custom amount. <button type="button" onClick={() => setManualTotalTyped(null)} style={{ background: 'none', border: 'none', color: '#e6c07a', cursor: 'pointer', padding: 0, fontSize: 11 }}>Use auto (${manualAutoTotal})</button></>}
                  </div>
                </Field>

                <Field label="NOTES (optional)">
                  <textarea value={manual.notes} onChange={e => setManual(m => ({ ...m, notes: e.target.value }))}
                    rows={3} style={{ ...inputStyle, resize: 'none' as const }} />
                </Field>

                {(
                  <div style={{ background: 'rgba(255,255,255,0.04)', padding: '14px 16px', border: '1px solid rgba(255,255,255,0.08)' }}>
                    <label style={labelStyle}>PAYMENT METHOD</label>
                    <div style={{ display: 'flex', gap: 16, marginBottom: 12, flexWrap: 'wrap' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12, color: 'rgba(255,255,255,0.7)' }}>
                        <input type="radio" name="chargeMode" checked={chargeMode === 'log-only'} onChange={() => setChargeMode('log-only')} />
                        Log only (no charge)
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12, color: 'rgba(255,255,255,0.7)' }}>
                        <input type="radio" name="chargeMode" checked={chargeMode === 'card-on-file'} onChange={() => setChargeMode('card-on-file')} />
                        Charge card on file{!loadingCards && cards.length === 0 ? ' (none found)' : ''}
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12, color: 'rgba(255,255,255,0.7)' }}>
                        <input type="radio" name="chargeMode" checked={chargeMode === 'link'} onChange={() => setChargeMode('link')} />
                        Text a payment link
                      </label>
                    </div>
                    {chargeMode === 'link' && (
                      <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)', lineHeight: 1.5 }}>
                        Books it now and texts {manual.phone || 'them'} a ${manualTotal} Square link. The booking shows paid once they pay.
                      </div>
                    )}
                    {chargeMode === 'card-on-file' && (
                      loadingCards ? (
                        <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)' }}>LOADING CARDS...</div>
                      ) : cards.length > 0 ? (
                        <select value={selectedCard?.id || ''} onChange={e => setSelectedCard(cards.find(c => c.id === e.target.value) || null)}
                          style={{ ...inputStyle, appearance: 'none' as const }}>
                          {cards.map(c => (
                            <option key={c.id} value={c.id} style={{ background: '#111' }}>{cardLabel(c)}</option>
                          ))}
                        </select>
                      ) : (
                        <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)' }}>No cards found</div>
                      )
                    )}
                  </div>
                )}

                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <input type="checkbox" id="sendSms" checked={manual.sendSms}
                    onChange={e => setManual(m => ({ ...m, sendSms: e.target.checked }))} />
                  <label htmlFor="sendSms" style={{ ...labelStyle, marginBottom: 0, cursor: 'pointer' }}>
                    SEND CONFIRMATION SMS
                  </label>
                </div>

                {submitError && (
                  <div style={{ color: '#ff6b6b', fontSize: 12 }}>{submitError}</div>
                )}
                {manualOverridable && (
                  <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 12, color: 'rgba(255,255,255,0.75)', cursor: 'pointer', lineHeight: 1.5 }}>
                    <input type="checkbox" checked={manualShareFloor} onChange={e => setManualShareFloor(e.target.checked)} style={{ marginTop: 2 }} />
                    <span>They agreed to share the floor with those bookings — book anyway. Then press the button again.</span>
                  </label>
                )}
                {manualLinkUrl && (
                  <div style={{ fontSize: 12, color: '#4ade80', lineHeight: 1.5 }}>
                    Booked, and the payment link was texted. <a href={manualLinkUrl} target="_blank" rel="noreferrer" style={{ color: '#e6c07a' }}>Open link</a>
                  </div>
                )}

                <button type="submit" disabled={submitting || submitSuccess}
                  style={{
                    background: submitSuccess ? '#4ade80' : '#fff', border: 'none',
                    padding: '14px', cursor: submitting ? 'wait' : 'pointer',
                    fontFamily: 'Inter, sans-serif', fontSize: 12, fontWeight: 500,
                    letterSpacing: '0.15em', color: '#080808',
                  }}>
                  {submitLabel}
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Closures (migration 143) — block time from the calendar, tap a band to undo */}
      {blockPrefill && (
        <BlockTimeModal
          key={`${blockPrefill.date}-${blockPrefill.startHour ?? 'day'}-${blockPrefill.setIds?.join(',') ?? 'all'}`}
          sets={closureSets} prefill={blockPrefill}
          onClose={() => setBlockPrefill(null)} onSaved={fetchClosures} />
      )}
      {openClosure && <ClosureDetailModal occ={openClosure} onClose={() => setOpenClosure(null)} onChanged={fetchClosures} />}
    </div>
  )
}
