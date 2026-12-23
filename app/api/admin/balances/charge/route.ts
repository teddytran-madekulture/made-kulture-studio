// /api/admin/balances/charge — charge a saved card for a payment link that
// nobody paid (2026-12-23). Teddy sends a link first so people see what they
// owe; this is the follow-up when they take too long. Never automatic.
//
//   GET  ?addOnId=…  → what would be charged, and the cards that can be used
//   POST { addOnId, cardId, expectedCents, payerConsent, sendSms }
//
// ⚠️ ONE LINK CAN COVER SEVERAL LINES (two lights sent together share an order).
// Charging one line and then killing the link would strand the others, so the
// whole unpaid link is charged at once and the screen lists every line.
//
// ⚠️ DOUBLE-PAYMENT is the risk here: the link stays live while we charge.
//   1. ask Square whether the link was already paid → refuse
//   2. CLAIM the rows (paid false→true) so a double tap charges once
//   3. charge; a decline releases the claim and leaves the link working
//   4. delete the link, then ask Square AGAIN. While we hold the claim the
//      webhook finds nothing to mark, so a payment in that window would be
//      silent. It raises an alert instead.
//
// The browser never sets the price or the card's owner: the amount comes from
// the rows (expectedCents only has to MATCH what was on screen) and the card
// has to be in the list this customer's lookup returns.
import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { Client, Environment } from 'square'
import { createClient } from '@supabase/supabase-js'
import { isAdminAuthed } from '@/lib/admin-auth'
import { savedCardsFor } from '@/lib/saved-cards'
import { sendSMSResult } from '@/lib/sms'
import { sendOwnerPush } from '@/lib/push'
import { addRewardForCharge, addRewardForPayer } from '@/lib/rewards'
import { firstName } from '@/lib/payer'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'
export const maxDuration = 60

const square = new Client({
  accessToken: process.env.SQUARE_ACCESS_TOKEN!,
  environment: process.env.SQUARE_ENVIRONMENT === 'production'
    ? Environment.Production : Environment.Sandbox,
})
const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

const COLS = `
  id, booking_id, paid, rate, quantity, label, square_payment_link_id, square_order_id, link_sent_at,
  payer_customer_id, payer_name, payer_phone, payer_email, equipment ( name ),
  bookings ( id, start_time, customer_id, customers ( name, phone, email ) )`

const centsOf = (r: any) => Math.round(Number(r.rate || 0) * Number(r.quantity || 1) * 100)
const labelOf = (r: any) => {
  const name = (r.equipment?.name as string) || (r.label as string) || 'Charge'
  return Number(r.quantity) > 1 ? `${r.quantity}x ${name}` : name
}
const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`
const fail = (error: string, status: number) => NextResponse.json({ error }, { status })

/** Every unpaid line on the same link as this one. */
async function loadBill(addOnId: string) {
  const { data: row, error } = await supabase.from('booking_add_ons').select(COLS).eq('id', addOnId).maybeSingle()
  if (error) return { error: error.message, status: 500 }
  if (!row) return { error: 'That charge no longer exists.', status: 404 }
  if ((row as any).paid) return { error: 'That charge is already paid.', status: 409 }
  let rows: any[] = [row]
  if ((row as any).square_order_id) {
    const { data: all, error: sibErr } = await supabase.from('booking_add_ons').select(COLS)
      .eq('square_order_id', (row as any).square_order_id)
      .eq('booking_id', (row as any).booking_id).eq('paid', false)
    if (sibErr) return { error: sibErr.message, status: 500 }
    if (all?.length) rows = all
  }
  const cents = rows.reduce((s, r) => s + centsOf(r), 0)
  if (!(cents > 0) || rows.some(r => !(centsOf(r) > 0))) return { error: 'This charge has no valid amount.', status: 409 }
  return { row: row as any, rows, cents }
}

/** Cards of whoever OWES it: the booker, or the other person paying (migration 183). */
async function cardsForBill(row: any) {
  if (!row.payer_name) return savedCardsFor({ bookingId: row.booking_id })
  // "Someone new" was typed in by hand, so there is no client record to trust.
  if (!row.payer_customer_id) return { cards: [], bookingCardProblem: `${row.payer_name} has no client record, so there is no saved card.` }
  const { data: c, error } = await supabase.from('customers').select('email').eq('id', row.payer_customer_id).maybeSingle()
  if (error) throw new Error(error.message)
  const email = (c?.email || '').trim().toLowerCase()
  if (!email) return { cards: [], bookingCardProblem: `${row.payer_name} has no email on file, so their cards can't be looked up.` }
  return savedCardsFor({ email })
}

/** Has the link's order taken money? Throws when Square can't say. */
async function linkWasPaid(orderId: string | null): Promise<boolean> {
  if (!orderId) return false
  try {
    const { result } = await square.ordersApi.retrieveOrder(orderId)
    if (result.order?.state === 'COMPLETED') return true
    return (result.order?.tenders ?? []).some(t => !['FAILED', 'VOIDED'].includes(t.cardDetails?.status ?? ''))
  } catch (e: any) {
    if (e?.statusCode === 404 || e?.errors?.[0]?.code === 'NOT_FOUND') return false
    throw e
  }
}

/** Turn the link off. Rows from a customer's own "add gear" have only the order id. */
async function killLink(linkId: string | null, orderId: string | null): Promise<boolean> {
  try {
    let id = linkId
    let cursor: string | undefined
    for (let page = 0; !id && orderId && page < 5; page++) {
      const { result } = await square.checkoutApi.listPaymentLinks(cursor, 100)
      id = (result.paymentLinks ?? []).find(l => l.orderId === orderId)?.id ?? null
      cursor = result.cursor
      if (!cursor) break
    }
    if (!id) return !orderId
    await square.checkoutApi.deletePaymentLink(id)
    return true
  } catch (e: any) {
    if (e?.statusCode === 404 || e?.errors?.[0]?.code === 'NOT_FOUND') return true
    console.error('[balances/charge] could not turn the link off', e)
    return false
  }
}

const DECLINES: Record<string, string> = {
  GENERIC_DECLINE: 'The bank declined it without giving a reason.',
  CARD_DECLINED: 'The bank declined the card.',
  INSUFFICIENT_FUNDS: 'The card does not have enough available.',
  TRANSACTION_LIMIT: 'The card does not have enough available, or hit its limit.',
  CARD_EXPIRED: 'The card has expired.',
  PAN_FAILURE: 'The card number is no longer valid.',
  CVV_FAILURE: 'The bank rejected the card details.',
  CARD_DECLINED_VERIFICATION_REQUIRED: 'The bank wants the customer to verify this payment themselves.',
}

export async function GET(req: NextRequest) {
  if (!isAdminAuthed(req)) return fail('Unauthorized', 401)
  const addOnId = req.nextUrl.searchParams.get('addOnId')
  if (!addOnId) return fail('addOnId is required.', 400)
  try {
    const bill = await loadBill(addOnId)
    if ('error' in bill) return fail(bill.error!, bill.status!)
    const { cards, bookingCardProblem } = await cardsForBill(bill.row)
    return NextResponse.json({
      cents: bill.cents,
      items: bill.rows.map(r => ({ label: labelOf(r), cents: centsOf(r) })),
      cards: cards.map(c => ({ id: c.id, brand: c.brand, last4: c.last4, isBookingCard: c.isBookingCard, prepaid: c.prepaidType === 'PREPAID', alert: c.alert?.type ?? null })),
      problem: bookingCardProblem,
      payerName: bill.row.payer_name ?? null,
      linkTexted: !!bill.row.link_sent_at,
    })
  } catch (e: any) {
    console.error('[balances/charge] preview failed', e)
    return fail('Could not load their saved cards. Try again.', 500)
  }
}

export async function POST(req: NextRequest) {
  if (!isAdminAuthed(req)) return fail('Unauthorized', 401)
  const { addOnId, cardId, expectedCents, payerConsent, sendSms } = await req.json().catch(() => ({} as any))
  if (typeof addOnId !== 'string' || typeof cardId !== 'string' || !addOnId || !cardId) return fail('Pick a card to charge.', 400)

  let bill: Awaited<ReturnType<typeof loadBill>>
  let card: Awaited<ReturnType<typeof savedCardsFor>>['cards'][number] | undefined
  try {
    bill = await loadBill(addOnId)
    if ('error' in bill) return fail(bill.error!, bill.status!)
    if (expectedCents !== bill.cents) return fail(`The amount changed to ${usd(bill.cents!)}. Close this and open it again.`, 409)
    if (bill.row.payer_name && payerConsent !== true) return fail(`Confirm ${bill.row.payer_name} agreed to have this card charged.`, 400)
    card = (await cardsForBill(bill.row)).cards.find(c => c.id === cardId)
    if (!card) return fail('That card is not one of this customer\'s saved cards.', 400)
  } catch (e) {
    console.error('[balances/charge] setup failed', e)
    return fail('Could not check their saved cards. Nothing was charged.', 502)
  }

  const row = bill.row
  const rows = bill.rows!
  const cents = bill.cents!
  const ids = rows.map(r => r.id)
  const orderId: string | null = row.square_order_id ?? null
  const booker = row.bookings?.customers ?? {}
  const payer = row.payer_name
    ? { customerId: row.payer_customer_id ?? null, name: row.payer_name as string, phone: row.payer_phone, email: row.payer_email ?? null }
    : null
  const who = payer?.name || booker.name || 'The customer'
  const summary = rows.map(labelOf).join(', ')

  // 1. Did they pay the link already?
  try {
    if (await linkWasPaid(orderId)) {
      return fail('Square shows this link was already paid, so nothing was charged. If it does not clear here in a few minutes, use Mark paid.', 409)
    }
  } catch (e) {
    console.error('[balances/charge] order check failed', e)
    return fail('Could not check with Square whether the link was paid. Nothing was charged. Try again.', 502)
  }

  // 2. Claim every line, or none.
  const { data: claimed, error: claimErr } = await supabase
    .from('booking_add_ons').update({ paid: true }).in('id', ids).eq('paid', false).select('id')
  if (claimErr) return fail(claimErr.message, 500)
  const release = async () => {
    const mine = (claimed ?? []).map(r => r.id)
    if (!mine.length) return true
    const { data, error } = await supabase.from('booking_add_ons').update({ paid: false }).in('id', mine).select('id')
    if (error || data?.length !== mine.length) { console.error('[balances/charge] release failed', mine, error); return false }
    return true
  }
  const RELEASE_NOTE = ' It may have dropped off this list by mistake, so check the booking.'
  if (claimed?.length !== ids.length) {
    const ok = await release()
    return fail(`Part of this was just paid or is already being charged. Reload the page.${ok ? '' : RELEASE_NOTE}`, 409)
  }

  // 3. Charge. Same key on the retry, so Square can never take it twice.
  const payment = {
    sourceId: card.id,
    customerId: card.squareCustomerId,
    idempotencyKey: randomUUID(),
    amountMoney: { amount: BigInt(cents), currency: 'USD' },
    locationId: process.env.SQUARE_LOCATION_ID!,
    note: `Made Kulture - ${summary}${payer ? ` (paid by ${payer.name})` : ''}`.slice(0, 500),
    buyerEmailAddress: (payer ? payer.email : booker.email) || undefined,
  }
  let paymentId: string | null = null
  let lastErr: any = null
  let unclear = false   // an attempt that may have gone through (timeout, 5xx)
  for (let attempt = 0; attempt < 2 && !paymentId; attempt++) {
    try {
      const { result } = await square.paymentsApi.createPayment(payment)
      paymentId = result.payment?.id ?? null
    } catch (e: any) {
      lastErr = e
      const clearNo = e?.statusCode >= 400 && e?.statusCode < 500 && e?.statusCode !== 408
      // After an unclear first try only a real decline settles it.
      if (clearNo) { if (DECLINES[e?.errors?.[0]?.code]) unclear = false; break }
      unclear = true
    }
  }
  if (!paymentId) {
    const released = await release()
    const note = released ? '' : RELEASE_NOTE
    console.error('[balances/charge] charge failed', lastErr)
    if (lastErr && !unclear) {
      const e0 = lastErr?.errors?.[0]
      return fail(`${DECLINES[e0?.code] || e0?.detail || 'The card was declined.'} Nothing was charged and their link still works.${note}`, 402)
    }
    // No clear answer: the money MAY have moved. Never invite a blind retry.
    await sendOwnerPush({ title: 'Check Square: charge unclear', body: `${usd(cents)} for ${who}. Square did not answer, so it may or may not have gone through.`, url: '/admin/balances', requireInteraction: true }).catch(() => {})
    return fail(`Square did not answer, so this may or may not have gone through. Look for ${usd(cents)} in Square before trying again.${note}`, 502)
  }

  // ── Money has moved. Nothing below may report failure; problems become notes.
  const notes: string[] = []

  // The PAYMENT id replaces the order id: the desk's "remove gear" refunds by it.
  const { data: stamped, error: stampErr } = await supabase
    .from('booking_add_ons').update({ square_order_id: paymentId }).in('id', ids).select('id')
  if (stampErr || stamped?.length !== ids.length) {
    console.error('[balances/charge] payment id not saved', paymentId, stampErr)
    notes.push('The payment reference was not saved, so refund it from Square if you ever need to.')
  }

  // 4. Link off, then check nobody paid it while we were charging.
  const killed = await killLink(row.square_payment_link_id ?? null, orderId)
  if (!killed) notes.push('The payment link could not be turned off. Delete it in Square so it can\'t be paid too.')
  try {
    if (await linkWasPaid(orderId)) {
      notes.push(`They ALSO paid the link just now. Refund one of the two ${usd(cents)} payments in Square.`)
      await sendOwnerPush({ title: `${who} paid twice`, body: `The link and the card both went through for ${usd(cents)}. Refund one in Square.`, url: '/admin/balances', requireInteraction: true })
    }
  } catch (e) {
    console.error('[balances/charge] after-check failed', e)
    notes.push('Could not confirm the link went unpaid. Give Square a quick look for a second payment.')
  }

  const { data: bk } = await supabase.from('bookings').select('total_amount').eq('id', row.booking_id).single()
  const { data: bumped, error: bumpErr } = bk
    ? await supabase.from('bookings').update({ total_amount: Math.round((Number(bk.total_amount || 0) + cents / 100) * 100) / 100 }).eq('id', row.booking_id).select('id')
    : { data: null, error: null }
  if (bumpErr || !bumped?.length) {
    console.error('[balances/charge] total not updated', row.booking_id, bumpErr)
    notes.push('The booking total did not update. Fix it in Edit Booking.')
  }

  // Same rewards as paying the link would have earned.
  if (payer) await addRewardForPayer(supabase, payer, row.booking_id, cents, 'charged balance')
  else await addRewardForCharge(supabase, row.booking_id, cents, 'charged balance')

  // A mini-session extras link finds its payment by this id (lib/mini-sessions-server).
  if (orderId) {
    const { error: miniErr } = await supabase.from('mini_sessions')
      .update({ extra_charge_status: 'charged', extra_payment_id: paymentId })
      .eq('extra_payment_id', orderId).eq('extra_charge_status', 'link_sent')
    if (miniErr) console.error('[balances/charge] mini session not updated', miniErr)
  }

  const noteFor = payer ? payer.customerId : row.bookings?.customer_id
  if (noteFor) {
    const day = new Date(row.bookings.start_time).toLocaleDateString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric' })
    const { error: noteErr } = await supabase.from('customer_notes').insert({
      customer_id: noteFor, tag: 'note',
      note: `Charged ${usd(cents)} to card ending ${card.last4} for ${summary} on the ${day} booking. The payment link was not paid.`,
    })
    if (noteErr) console.error('[balances/charge] note failed', noteErr)
  }

  if (sendSms === true) {
    const phone = payer ? payer.phone : booker.phone
    const text = `Made Kulture: Hi ${firstName(payer?.name ?? booker.name)}, we've charged ${usd(cents)} to your card ending in ${card.last4} for ${summary.replace(/\s*→\s*/g, ' to ')}. The payment link we sent is closed, so there's nothing else to do. Questions? Text (832) 408-1631.`
    const sms = phone ? await sendSMSResult(phone, text, { sentBy: 'admin' }) : { ok: false, error: 'no phone number on file' }
    if (!sms.ok) notes.push(`The receipt text did not send (${sms.error ?? 'unknown error'}).`)
  }

  return NextResponse.json({ ok: true, cents, last4: card.last4, who, note: notes.join(' ') || null })
}
