import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, Link2, SlidersHorizontal, UserPlus, Users } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { cn } from '@/lib/cn'
import { readDevicePref, writeDevicePref } from '@/lib/settings'
import { friendTrend, NO_GROUP, type FriendNet } from '@/domain/balances'
import { money } from '@/domain/money'
import type { Uuid } from '@/domain/types'
import { AddFriendSheet } from '@/features/friends/AddFriendSheet'
import { InviteSheet } from '@/features/invite/InviteSheet'
import { WaitingPayments } from '@/features/settle/WaitingPayments'
import { Avatar } from '@/components/Avatar'
import { Balance, Button, Empty, IconButton, Money, OptionList, SectionTitle, Sheet } from '@/components/ui'

export type BalanceFilter = 'none' | 'outstanding' | 'you-owe' | 'owes-you'

export const passes = (filter: BalanceFilter, net: number) =>
  filter === 'outstanding' ? net !== 0 : filter === 'you-owe' ? net < 0 : filter === 'owes-you' ? net > 0 : true

const FILTERS: { value: BalanceFilter; label: string }[] = [
  { value: 'none', label: 'Everyone' },
  { value: 'outstanding', label: 'Friends with outstanding balances' },
  { value: 'you-owe', label: 'Friends you owe' },
  { value: 'owes-you', label: 'Friends who owe you' },
]

const EMPTY_NET: FriendNet = { net: 0, byGroup: {} }

export default function Home() {
  const { L, nets, total, person } = useAppData()
  const [filter, setFilter] = useState<BalanceFilter>(() => readDevicePref('friendFilter', 'none'))
  const [showSettled, setShowSettled] = useState<boolean>(() => readDevicePref('showSettledFriends', true))
  const [sheet, setSheet] = useState<'filter' | 'add' | 'invite' | null>(null)

  const { active, settled, owed, owe } = useMemo(() => {
    const rows = L.friendIds.map((id) => ({ id, bucket: nets[id] ?? EMPTY_NET }))
    const shown = rows.filter((r) => passes(filter, r.bucket.net))
    return {
      active: shown.filter((r) => r.bucket.net !== 0).sort((a, b) => Math.abs(b.bucket.net) - Math.abs(a.bucket.net)),
      settled: shown.filter((r) => r.bucket.net === 0).sort((a, b) => person(a.id).full_name.localeCompare(person(b.id).full_name)),
      owed: Object.values(nets).reduce((t, n) => t + Math.max(0, n.net), 0),
      owe: Object.values(nets).reduce((t, n) => t + Math.max(0, -n.net), 0),
    }
  }, [L, nets, filter, person])

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <section className="aurora animate-rise rounded-[28px] p-5 sm:p-7">
        <p className="text-sm text-white/70">{total > 0 ? 'Overall, you are owed' : total < 0 ? 'Overall, you owe' : 'Overall'}</p>
        <p className="mt-1 font-display text-4xl font-semibold sm:text-5xl">{total === 0 ? 'All settled up' : <Money paise={total} />}</p>
        <div className="mt-5 grid grid-cols-2 gap-3">
          <div className="rounded-2xl bg-white/10 px-4 py-3 ring-1 ring-white/15">
            <p className="text-xs text-white/70">You are owed</p>
            <Money paise={owed} className="text-lg font-semibold" />
          </div>
          <div className="rounded-2xl bg-white/10 px-4 py-3 ring-1 ring-white/15">
            <p className="text-xs text-white/70">You owe</p>
            <Money paise={owe} className="text-lg font-semibold" />
          </div>
        </div>
      </section>

      <WaitingPayments incomingOnly />

      {!L.friendIds.length ? (
        <div className="card">
          <Empty
            icon={<Users className="size-6" />}
            title="Add somebody to split with"
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Button icon={<UserPlus className="size-4" />} onClick={() => setSheet('add')}>
                  Add a friend
                </Button>
                <Button variant="secondary" icon={<Link2 className="size-4" />} onClick={() => setSheet('invite')}>
                  Send an invite link
                </Button>
              </div>
            }
          >
            Add a friend by email, or send a link to someone who has not signed up yet.
          </Empty>
        </div>
      ) : (
        <section>
          <SectionTitle
            action={
              <span className="flex">
                <IconButton label="Filter friends" className={cn(filter !== 'none' && 'text-brand-ink')} onClick={() => setSheet('filter')}>
                  <SlidersHorizontal className="size-[18px]" />
                </IconButton>
                <IconButton label="Add a friend" onClick={() => setSheet('add')}>
                  <UserPlus className="size-[18px]" />
                </IconButton>
              </span>
            }
          >
            Friends
          </SectionTitle>

          {!active.length && !settled.length ? (
            <div className="card">
              <Empty
                title="Nobody matches that filter"
                action={
                  <Button variant="secondary" size="sm" onClick={() => pick('none')}>
                    Show everyone
                  </Button>
                }
              />
            </div>
          ) : (
            <>
              {active.length > 0 && (
                <div className="card divide-y divide-line overflow-hidden">
                  {active.map((r) => (
                    <FriendRow key={r.id} id={r.id} bucket={r.bucket} />
                  ))}
                </div>
              )}
              {settled.length > 0 && (
                <div className="mt-5">
                  <button
                    type="button"
                    aria-expanded={showSettled}
                    className="mb-2 flex w-full items-center gap-1.5 px-1 text-sm font-medium text-ink-3 hover:text-ink-2"
                    onClick={() => {
                      writeDevicePref('showSettledFriends', !showSettled)
                      setShowSettled(!showSettled)
                    }}
                  >
                    Settled up · {settled.length}
                    <ChevronDown className={cn('size-4 transition', showSettled && 'rotate-180')} />
                  </button>
                  {showSettled && (
                    <div className="card divide-y divide-line overflow-hidden">
                      {settled.map((r) => (
                        <FriendRow key={r.id} id={r.id} bucket={r.bucket} />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      )}

      <Sheet open={sheet === 'filter'} onClose={() => setSheet(null)} title="Show which friends" size="sm">
        <OptionList value={filter} options={FILTERS} onPick={pick} />
      </Sheet>
      <AddFriendSheet open={sheet === 'add'} onClose={() => setSheet(null)} onInvite={() => setSheet('invite')} />
      <InviteSheet open={sheet === 'invite'} onClose={() => setSheet(null)} />
    </div>
  )

  function pick(next: BalanceFilter) {
    setFilter(next)
    writeDevicePref('friendFilter', next)
    setSheet(null)
  }
}

function FriendRow({ id, bucket }: { id: Uuid; bucket: FriendNet }) {
  const { L, person } = useAppData()
  const p = person(id)
  // A single source says nothing the row does not already say.
  const parts = Object.entries(bucket.byGroup)
    .filter(([, v]) => v !== 0)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
  return (
    <Link to={`/friends/${id}`} className="block px-4 py-3 transition hover:bg-surface-2">
      <span className="flex items-center gap-3">
        <Avatar id={id} />
        <span className="min-w-0 flex-1 truncate font-medium">{p.full_name}</span>
        <Trend id={id} />
        <Balance net={bucket.net} />
      </span>
      {parts.length > 1 && (
        <span className="mt-2 ml-[52px] block space-y-0.5 border-l border-line-strong pl-3 text-xs text-ink-3">
          {parts.map(([gid, v]) => (
            <span key={gid} className="block truncate">
              {v > 0 ? `${p.full_name.split(' ')[0]} owes you ` : 'You owe '}
              <Money paise={v} className={v > 0 ? 'text-good' : 'text-bad'} />
              {gid === NO_GROUP ? ' outside groups' : ` in ${L.groups[gid]?.name ?? 'a group'}`}
            </span>
          ))}
        </span>
      )}
    </Link>
  )
}

/** Whether a balance is growing matters more than today's figure. */
function Trend({ id }: { id: Uuid }) {
  const { L } = useAppData()
  const values = useMemo(() => friendTrend(L, id, 12).map((p) => p.paise), [L, id])
  if (values.filter((v) => v !== 0).length < 2) return null

  const W = 54
  const H = 22
  const PAD = 2
  const min = Math.min(...values)
  const max = Math.max(...values)
  const x = (i: number) => PAD + (i / (values.length - 1)) * (W - PAD * 2)
  const y = (v: number) => H - PAD - ((v - min) / (max - min || 1)) * (H - PAD * 2)
  const last = values[values.length - 1]
  const previous = values[values.length - 2]
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={`Balance over twelve months, now ${money(last)}`} className="money hidden shrink-0 min-[380px]:block">
      {min <= 0 && max >= 0 && <path d={`M${PAD} ${y(0)} L${W - PAD} ${y(0)}`} stroke="var(--color-line-strong)" strokeDasharray="2 2" />}
      <path
        d={values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ')}
        fill="none"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        stroke={last > previous ? 'var(--color-good)' : last < previous ? 'var(--color-bad)' : 'var(--color-ink-3)'}
      />
    </svg>
  )
}
