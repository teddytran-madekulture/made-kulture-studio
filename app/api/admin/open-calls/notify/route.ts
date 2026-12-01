// Admin — Open Call vote alerts (lib/open-call-alerts.ts).
//   GET  ?callId=…            → preview: who each push reaches, how many of them
//                               have a device, and when each was last sent
//   POST { callId, kind }     → send it. kind = 'open' | 'last_call'
//
// Only while the call is in its VOTING window. Each kind sends at most once per
// 20 hours per call (a double tap or a second tab can't push everyone twice);
// the claim is a rate_limit_hits row, which the table prunes after a day.
import { NextRequest, NextResponse } from 'next/server'
import { isAdminAuthed } from '@/lib/admin-auth'
import { supabaseAdmin } from '@/lib/supabase'
import { rateLimit } from '@/lib/rate-limit'
import { memberPushConfigured } from '@/lib/member-push'
import { voteAudience, voteRecipients, sendVoteAlerts, VOTE_ALERT_KINDS, type VoteAlertKind } from '@/lib/open-call-alerts'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'
export const maxDuration = 60

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ONCE_MS = 20 * 60 * 60_000
const keyFor = (callId: string, kind: VoteAlertKind) => `opencall:notify:${callId}:${kind}`

export async function GET(req: NextRequest) {
  if (!isAdminAuthed(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const callId = req.nextUrl.searchParams.get('callId') ?? ''
  if (!UUID.test(callId)) return NextResponse.json({ error: 'Bad call id.' }, { status: 400 })
  const sb = supabaseAdmin()
  try {
    const a = await voteAudience(sb, callId)
    const kinds: Record<string, unknown> = {}
    for (const kind of VOTE_ALERT_KINDS) {
      const list = voteRecipients(a, kind)
      const listedIds = new Set(a.listed.map(p => p.id))
      const toListed = list.filter(r => listedIds.has(r.id))
      const toIncomplete = list.filter(r => !listedIds.has(r.id))
      const { data: last } = await sb.from('rate_limit_hits').select('at').eq('key', keyFor(callId, kind)).order('at', { ascending: false }).limit(1)
      kinds[kind] = {
        listed: toListed.length, listedReach: toListed.filter(r => a.withDevice.has(r.id)).length,
        incomplete: toIncomplete.length, incompleteReach: toIncomplete.filter(r => a.withDevice.has(r.id)).length,
        sample: [toListed[0], toIncomplete[0]].filter(Boolean).map(r => ({ title: r!.title, body: r!.body })),
        lastSent: last?.[0]?.at ?? null,
      }
    }
    return NextResponse.json({ phase: a.phase, voted: a.voted.size, kinds })
  } catch (e: any) {
    console.error('[open-call notify] preview failed:', e)
    return NextResponse.json({ error: e?.message || 'Preview failed.' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  if (!isAdminAuthed(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const b = await req.json().catch(() => ({}))
  const callId = String(b.callId ?? '')
  const kind = b.kind as VoteAlertKind
  if (!UUID.test(callId)) return NextResponse.json({ error: 'Bad call id.' }, { status: 400 })
  if (!VOTE_ALERT_KINDS.includes(kind)) return NextResponse.json({ error: 'Bad kind.' }, { status: 400 })
  const sb = supabaseAdmin()
  try {
    const a = await voteAudience(sb, callId)
    if (a.phase !== 'voting') return NextResponse.json({ error: 'Voting is not open for this call.' }, { status: 409 })
    // Local dev has no push keys but shares the live database: refuse rather
    // than burn the once-a-day claim on a send that reaches nobody.
    if (!memberPushConfigured()) return NextResponse.json({ error: 'Push is not set up here (local dev). Send from the live site.' }, { status: 503 })
    // Claim BEFORE sending. Fails closed: if the claim can't be counted, nothing sends.
    const claim = await rateLimit(keyFor(callId, kind), 1, ONCE_MS, { message: 'Already sent in the last 20 hours.' })
    if (!claim.allowed) return NextResponse.json({ error: claim.message }, { status: 429 })
    const r = await sendVoteAlerts(a, kind)
    console.log('[open-call notify]', callId, kind, r)
    return NextResponse.json(r)
  } catch (e: any) {
    console.error('[open-call notify] send failed:', e)
    return NextResponse.json({ error: e?.message || 'Send failed.' }, { status: 500 })
  }
}
