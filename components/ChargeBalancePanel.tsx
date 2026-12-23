'use client'
// The "Charge card" panel on Admin → Balances. Shows exactly what will be
// charged and to which card; the server re-prices and re-checks all of it.
import { useEffect, useState } from 'react'

interface Preview {
  cents: number
  items: { label: string; cents: number }[]
  cards: { id: string; brand: string | null; last4: string | null; isBookingCard: boolean; prepaid: boolean; alert: string | null }[]
  problem: string | null
  payerName: string | null
  linkTexted: boolean
}

const money = (c: number) => `$${(c / 100).toFixed(2).replace(/\.00$/, '')}`
const DIM = 'rgba(255,255,255,0.5)', LINE = 'rgba(255,255,255,0.14)', GOLD = '#d4a843', RED = '#e57373'
const check = { display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginTop: 10, cursor: 'pointer' } as const

export default function ChargeBalancePanel({ addOnId, onBusy, onClose, onDone }: {
  addOnId: string; onBusy: (b: boolean) => void; onClose: () => void; onDone: (msg: string) => void
}) {
  const [data, setData] = useState<Preview | null>(null)
  const [cardId, setCardId] = useState<string | null>(null)
  const [consent, setConsent] = useState(false)
  const [sendSms, setSendSms] = useState(true)
  const [working, setWorking] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    let alive = true
    fetch(`/api/admin/balances/charge?addOnId=${encodeURIComponent(addOnId)}`, { cache: 'no-store' })
      .then(async r => {
        const d = await r.json().catch(() => ({}))
        if (!alive) return
        if (!r.ok) { setErr(d?.error || 'Could not load their saved cards.'); return }
        setData(d); setCardId(d.cards[0]?.id ?? null)
      })
      .catch(() => { if (alive) setErr('Could not load their saved cards.') })
    return () => { alive = false }
  }, [addOnId])

  const card = data?.cards.find(c => c.id === cardId) ?? null
  const ready = !!data && !!card && !working && (!data.payerName || consent)

  const charge = async () => {
    if (!ready || !data || !card) return
    setWorking(true); onBusy(true); setErr('')
    try {
      const r = await fetch('/api/admin/balances/charge', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ addOnId, cardId: card.id, expectedCents: data.cents, payerConsent: consent, sendSms }),
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok || !d?.ok) setErr(d?.error || 'No clear answer came back. Check Square before trying again.')
      else onDone(`Charged ${money(d.cents)} to ${d.who}'s card ending ${d.last4}.${d.note ? ' ' + d.note : ''}`)
    } catch {
      setErr('The connection dropped, so this may or may not have gone through. Check Square before trying again.')
    }
    setWorking(false); onBusy(false)
  }

  return (
    <div style={{ marginTop: 14, paddingTop: 14, borderTop: `1px solid ${LINE}` }}>
      {!data && !err && <div style={{ fontSize: 13, color: DIM }}>Loading their saved cards…</div>}
      {data && (
        <>
          {data.items.length > 1 && (
            <div style={{ fontSize: 12, color: DIM, marginBottom: 10, lineHeight: 1.6 }}>
              This link covers {data.items.length} items, charged together: {data.items.map(i => `${i.label} (${money(i.cents)})`).join(', ')}
            </div>
          )}
          {!data.linkTexted && (
            <div style={{ fontSize: 12, color: RED, marginBottom: 10 }}>There&apos;s no record of this link being texted to them. Make sure they agreed to it first.</div>
          )}
          {data.cards.length === 0 && (
            <div style={{ fontSize: 13, color: DIM }}>{data.problem || 'No saved card for this customer.'} The payment link is the way to collect this one.</div>
          )}
          {data.cards.map(c => (
            <label key={c.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '8px 10px', marginBottom: 6, borderRadius: 6, border: `1px solid ${c.id === cardId ? GOLD : LINE}`, fontSize: 13, cursor: 'pointer' }}>
              <input type="radio" name={`card-${addOnId}`} checked={c.id === cardId} disabled={working} onChange={() => setCardId(c.id)} />
              <span>{(c.brand || 'Card').replace(/_/g, ' ')} ····{c.last4}</span>
              {c.isBookingCard && <span style={{ fontSize: 11, color: GOLD }}>Used for this booking</span>}
              {c.prepaid && <span style={{ fontSize: 11, color: '#f5a623' }}>Prepaid</span>}
              {c.alert && <span style={{ fontSize: 11, color: RED }}>{c.alert === 'card.disabled' ? 'Disabled by the bank' : 'Changed by the bank'}</span>}
            </label>
          ))}
          {data.cards.length > 0 && (
            <>
              {data.payerName && (
                <label style={check}><input type="checkbox" checked={consent} disabled={working} onChange={e => setConsent(e.target.checked)} />{data.payerName} agreed to have this card charged</label>
              )}
              <label style={check}><input type="checkbox" checked={sendSms} disabled={working} onChange={e => setSendSms(e.target.checked)} />Text them a receipt</label>
            </>
          )}
        </>
      )}
      {err && <div style={{ color: RED, fontSize: 13, marginTop: 10, lineHeight: 1.5 }}>{err}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
        {data && card && (
          <button onClick={charge} disabled={!ready} style={{ background: GOLD, color: '#0b0b0d', border: 'none', borderRadius: 6, padding: '9px 14px', fontSize: 13, fontWeight: 700, cursor: ready ? 'pointer' : 'default', opacity: ready ? 1 : 0.5 }}>
            {working ? 'Charging…' : `Charge ${money(data.cents)} to ····${card.last4}`}
          </button>
        )}
        <button onClick={onClose} disabled={working} style={{ background: 'transparent', color: DIM, border: `1px solid ${LINE}`, borderRadius: 6, padding: '9px 14px', fontSize: 13, cursor: 'pointer' }}>Close</button>
      </div>
    </div>
  )
}
