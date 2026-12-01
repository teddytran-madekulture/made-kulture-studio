// 2026-12-01 — VOTE ALERTS for an Open Call. Before this, nothing told members
// a vote had opened: the only signal was the gold "Vote now" card on the
// directory home, which only people already browsing the directory saw.
//
// Two pushes, sent by Teddy from Admin → Open Calls (never automatic):
//   'open'      → LISTED members: "voting is open"
//                 + opted-in-but-INCOMPLETE members: "finish your profile to vote"
//   'last_call' → LISTED members who have NOT voted yet
// Members who already voted are skipped in both.
//
// PUSH ONLY (app + website push). Email is a separate decision. A member with
// no device enabled gets nothing; the preview says how many that is.
//
// "Listed" is the same test the vote route uses (lib/directory-access.ts →
// profileBlockers), so the push can never invite someone the vote then refuses.
import type { SupabaseClient } from '@supabase/supabase-js'
import { selectAll } from '@/lib/select-all'
import { profileBlockers, type ListingBlocker } from '@/lib/directory-listing'
import { sendMemberPush } from '@/lib/member-push'
import { centralDate, openCallPhase } from '@/lib/open-calls'

export type VoteAlertKind = 'open' | 'last_call'
export const VOTE_ALERT_KINDS: VoteAlertKind[] = ['open', 'last_call']

type Person = { id: string; blockers: ListingBlocker[] }
export interface VoteAudience {
  callId: string; slug: string; title: string; phase: string; closesAt: string | null; shortlisted: number
  listed: Person[]; incomplete: Person[]; voted: Set<string>; withDevice: Set<string>
}

// Plain words for the push body. Order matches how members fix them.
const FIX: Record<ListingBlocker, string> = {
  'no name': 'your name', 'no role': 'a role', 'no bio': 'a bio',
  'nothing to show': 'a photo or link', 'vendor agreement': 'the vendor agreement',
}

/** Who each push would reach. THROWS on any lookup error — a failed read must
 *  never turn into "send to nobody" or "send to the wrong people". */
export async function voteAudience(sb: SupabaseClient, callId: string): Promise<VoteAudience> {
  const { data: c, error } = await sb.from('open_calls')
    .select('id, slug, title, status, opens_at, closes_at, voting_opens_at, voting_closes_at').eq('id', callId).maybeSingle()
  if (error) throw new Error(`call lookup failed: ${error.message}`)
  if (!c) throw new Error('Call not found.')

  const { count: shortlisted, error: sErr } = await sb.from('open_call_submissions')
    .select('id', { count: 'exact', head: true }).eq('call_id', callId).in('status', ['shortlisted', 'winner'])
  if (sErr) throw new Error(`entries lookup failed: ${sErr.message}`)

  const { data: profs, error: pErr } = await selectAll(() => sb.from('customer_profiles')
    .select('id, full_name, roles, bio, instagram, links, account_type, directory_opt_in, vendor_terms_accepted_at')
    .eq('directory_opt_in', true).order('id'))
  if (pErr) throw new Error(`profiles lookup failed: ${pErr.message}`)
  const { data: pics, error: picErr } = await selectAll(() => sb.from('portfolio_images').select('user_id').order('id'))
  if (picErr) throw new Error(`photos lookup failed: ${picErr.message}`)
  const withPhoto = new Set((pics ?? []).map((r: any) => r.user_id))

  const listed: Person[] = [], incomplete: Person[] = []
  for (const p of (profs ?? []) as any[]) {
    const blockers = profileBlockers(p, withPhoto.has(p.id))
    ;(blockers.length ? incomplete : listed).push({ id: p.id, blockers })
  }

  const { data: votes, error: vErr } = await selectAll(() => sb.from('open_call_votes').select('voter_id').eq('call_id', callId).order('voter_id'))
  if (vErr) throw new Error(`votes lookup failed: ${vErr.message}`)
  const voted = new Set((votes ?? []).map((v: any) => v.voter_id as string))

  // Who has at least one device that can show a push: the store apps
  // (native_push_tokens) or the website / home-screen app (member_push_subscriptions).
  const { data: nat, error: nErr } = await selectAll(() => sb.from('native_push_tokens').select('user_id').order('user_id'))
  if (nErr) throw new Error(`app device lookup failed: ${nErr.message}`)
  const { data: web, error: wErr } = await selectAll(() => sb.from('member_push_subscriptions').select('user_id').order('user_id'))
  if (wErr) throw new Error(`web device lookup failed: ${wErr.message}`)
  const withDevice = new Set([...(nat ?? []), ...(web ?? [])].map((r: any) => r.user_id as string))

  return {
    callId: c.id, slug: c.slug, title: c.title, phase: openCallPhase(c as any), closesAt: c.voting_closes_at,
    shortlisted: shortlisted ?? 0, listed, incomplete, voted, withDevice,
  }
}

/** The people one kind of push goes to, and what each is told. */
export function voteRecipients(a: VoteAudience, kind: VoteAlertKind): { id: string; title: string; body: string; url: string }[] {
  const closes = closingPhrase(a.closesAt)
  const series = a.shortlisted === 1 ? '1 series is' : `${a.shortlisted} series are`
  const voteUrl = `/submissions#${a.slug}`
  const notVoted = (p: Person) => !a.voted.has(p.id)

  if (kind === 'last_call') {
    return a.listed.filter(notVoted).map(p => ({
      id: p.id, url: voteUrl,
      title: `Last call: vote on ${a.title}`,
      body: `Voting ${closes}. Pick your favorite series.`,
    }))
  }
  return [
    ...a.listed.filter(notVoted).map(p => ({
      id: p.id, url: voteUrl,
      title: `${a.title}: voting is open`,
      body: `${series} up. Pick your favorite. Voting ${closes}.`,
    })),
    ...a.incomplete.filter(notVoted).map(p => {
      const missing = p.blockers.map(b => FIX[b] ?? b)
      const list = missing.length > 1 ? `${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]}` : missing[0]
      return {
        id: p.id, url: '/account/profile',
        title: `Vote on ${a.title}`,
        body: `Add ${list} to your directory profile to vote. Voting ${closes}.`,
      }
    }),
  ]
}

/** "closes tonight at 11:59 PM" on the last day, otherwise "closes Sunday, Dec 7". */
function closingPhrase(iso: string | null): string {
  if (!iso) return 'is open now'
  const day = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(d)
  if (day(new Date()) === day(new Date(iso))) return 'closes tonight at 11:59 PM'
  return `closes ${centralDate(iso, { weekday: 'long', month: 'short', day: 'numeric' })}`
}

/** Send one kind. Never throws past here; returns how many members had at
 *  least one device ACCEPT the push (accepted, not seen). */
export async function sendVoteAlerts(a: VoteAudience, kind: VoteAlertKind): Promise<{ recipients: number; reached: number }> {
  const list = voteRecipients(a, kind)
  let reached = 0
  for (let i = 0; i < list.length; i += 10) {
    const chunk = list.slice(i, i + 10)
    const n = await Promise.all(chunk.map(r =>
      sendMemberPush(r.id, { title: r.title, body: r.body, url: r.url, tag: `opencall-${a.callId}-${kind}` }).catch(() => 0)))
    reached += n.filter(x => x > 0).length
  }
  return { recipients: list.length, reached }
}
