// Attach guest bookings to the website account that owns the same email.
//
// 2026-12-13: a booking is tied to an account (bookings.auth_user_id) only if
// the person was SIGNED IN when they paid. Someone who booked as a guest and
// made an account later (Aaliyah Chaffen: booked 12/11, signed up 12/13) had
// bookings tied to nobody, so the admin "cancel to studio credit" refused
// with "this booking has no account". My Bookings already finds them by
// email, but credit, rewards and standing key on auth_user_id.
//
// Rules:
//   - CONFIRMED email only. Google/Apple sign-ins are confirmed; email/password
//     sign-ups count once they click the link. Without this, anyone could sign
//     up with someone else's address and pick up their bookings + door codes.
//   - Only rows with auth_user_id NULL. Never moves a booking between accounts.
//   - Primary customers.email only, not alt_emails (an old address could now
//     belong to someone else).
//   - Money is untouched. A guest surcharge they paid stays on the row: they
//     were not a member when they booked.
import type { SupabaseClient } from '@supabase/supabase-js'
import { normEmail } from '@/lib/customer-email'
import { findAuthUserIdByEmail } from '@/lib/auth-user'

/** Link every unlinked booking under this confirmed email to the account. THROWS on a DB error. */
export async function linkBookingsByEmail(db: SupabaseClient, userId: string, confirmedEmail: string): Promise<number> {
  const email = normEmail(confirmedEmail)
  if (!email || !userId) return 0
  const { data: custs, error: cErr } = await db.from('customers').select('id').eq('email', email)
  if (cErr) throw new Error(`customers lookup: ${cErr.message}`)
  const ids = (custs ?? []).map((c: any) => c.id)
  if (!ids.length) return 0
  const { data, error } = await db.from('bookings').update({ auth_user_id: userId })
    .in('customer_id', ids).is('auth_user_id', null).select('id')
  if (error) throw new Error(`bookings link: ${error.message}`)
  return data?.length ?? 0
}

/**
 * One booking with no account: find a CONFIRMED login for its customer email
 * and link it. Returns the account id, or null when there isn't one.
 * THROWS on a lookup/DB error so a failure is never mistaken for "no account".
 */
export async function linkBookingToAccountByEmail(db: SupabaseClient, bookingId: string, customerEmail: string | null | undefined): Promise<string | null> {
  const email = normEmail(customerEmail)
  if (!email) return null
  const uid = await findAuthUserIdByEmail(db, email)
  if (!uid) return null
  const { data: au, error: auErr } = await db.auth.admin.getUserById(uid)
  if (auErr) throw new Error(`getUserById: ${auErr.message}`)
  if (!au?.user?.email_confirmed_at) return null
  const { data, error } = await db.from('bookings').update({ auth_user_id: uid })
    .eq('id', bookingId).is('auth_user_id', null).select('id')
  if (error) throw new Error(`booking link: ${error.message}`)
  return data?.length ? uid : null
}
