import { NextRequest, NextResponse } from 'next/server'
import { isAdminAuthed } from '@/lib/admin-auth'
import { savedCardsFor } from '@/lib/saved-cards'

// GET /api/admin/booking-cards?bookingId=XXX
// Resolves the saved cards available to charge for a booking's customer —
// ROBUSTLY. A single email often has several duplicate Square customer profiles
// (from merges / Acuity / third-party imports), and the card saved at checkout
// can live on a DIFFERENT profile than the one linked in our DB. So we gather
// every candidate Square profile (the booking's linked customer + every profile
// matching the email), list each one's cards, and dedupe by fingerprint. Each
// returned card carries its OWNING squareCustomerId so the charge can pair them
// (Square rejects a card id charged under the wrong customer id).

export async function GET(req: NextRequest) {
  if (!isAdminAuthed(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // ?bookingId=… (Edit Booking) or ?email=… (Manual Booking, 2026-10-07 — a
  // guest's card lives on their past booking, not their customer record, so
  // the old customer-record check never found it).
  const bookingId = req.nextUrl.searchParams.get('bookingId')
  const emailParam = (req.nextUrl.searchParams.get('email') || '').trim().toLowerCase()
  if (!bookingId && !emailParam) return NextResponse.json({ cards: [] })

  try {
    const { cards, bookingCardProblem } = await savedCardsFor({ bookingId, email: emailParam })
    return NextResponse.json({ cards, bookingCardProblem })
  } catch (err: any) {
    console.error('[booking-cards] error:', err)
    return NextResponse.json({ cards: [], error: err?.message || 'Failed to load cards' }, { status: 200 })
  }
}
