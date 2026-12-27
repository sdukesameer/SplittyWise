import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, Plus, SlidersHorizontal, Users } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { cn } from '@/lib/cn'
import { readDevicePref, writeDevicePref } from '@/lib/settings'
import { groupList, myGroupPairs, NO_GROUP, type GroupListEntry } from '@/domain/balances'
import { CreateGroupSheet } from '@/features/groups/GroupForms'
import { Avatar } from '@/components/Avatar'
import { Balance, Button, Empty, IconButton, Money, OptionList, SectionTitle, Sheet } from '@/components/ui'
import { passes, type BalanceFilter } from './Home'

const FILTERS: { value: BalanceFilter; label: string }[] = [
  { value: 'none', label: 'All groups' },
  { value: 'outstanding', label: 'Groups with an outstanding balance' },
  { value: 'you-owe', label: 'Groups where you owe' },
  { value: 'owes-you', label: 'Groups where you are owed' },
]

export default function Groups() {
  const { L } = useAppData()
  const [filter, setFilter] = useState<BalanceFilter>(() => readDevicePref('groupFilter', 'none'))
  const [showSettled, setShowSettled] = useState<boolean>(() => readDevicePref('showSettledGroups', true))
  const [sheet, setSheet] = useState<'filter' | 'create' | null>(null)

  const all = useMemo(() => groupList(L), [L])
  const shown = all.filter((e) => passes(filter, e.summary.myNet))
  const active = shown.filter((e) => e.summary.myNet !== 0).sort((a, b) => Math.abs(b.summary.myNet) - Math.abs(a.summary.myNet))
  const settled = shown.filter((e) => e.summary.myNet === 0).sort((a, b) => a.group.name.localeCompare(b.group.name))

  const pick = (next: BalanceFilter) => {
    setFilter(next)
    writeDevicePref('groupFilter', next)
    setSheet(null)
  }

  return (
    <div className="mx-auto max-w-4xl">
      {!all.length ? (
        <div className="card">
          <Empty
            icon={<Users className="size-6" />}
            title="No groups yet"
            action={
              <Button icon={<Plus className="size-4" />} onClick={() => setSheet('create')}>
                Start a group
              </Button>
            }
          >
            A flat, a trip, a couple: anything you share costs on more than once.
          </Empty>
        </div>
      ) : (
        <>
          <SectionTitle
            action={
              <span className="flex items-center gap-1">
                <IconButton label="Filter groups" className={cn(filter !== 'none' && 'text-brand-ink!')} onClick={() => setSheet('filter')}>
                  <SlidersHorizontal className="size-4.5" />
                </IconButton>
                <Button size="sm" variant="soft" icon={<Plus className="size-4" />} onClick={() => setSheet('create')}>
                  New group
                </Button>
              </span>
            }
          >
            Your groups
          </SectionTitle>

          {!shown.length && (
            <div className="card">
              <Empty
                title="No groups match that filter"
                action={
                  <Button variant="secondary" size="sm" onClick={() => pick('none')}>
                    Show all groups
                  </Button>
                }
              />
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {active.map((e) => (
              <GroupCard key={e.id ?? NO_GROUP} entry={e} />
            ))}
          </div>
          {settled.length > 0 && (
            <div className="mt-6">
              <button
                type="button"
                aria-expanded={showSettled}
                className="mb-1 flex items-center gap-1.5 px-1 py-2 text-sm font-medium text-ink-3 hover:text-ink-2"
                onClick={() => {
                  writeDevicePref('showSettledGroups', !showSettled)
                  setShowSettled(!showSettled)
                }}
              >
                Settled up · {settled.length}
                <ChevronDown className={cn('size-4 transition-transform', showSettled && 'rotate-180')} />
              </button>
              {showSettled && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {settled.map((e) => (
                    <GroupCard key={e.id ?? NO_GROUP} entry={e} />
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}

      <Sheet open={sheet === 'filter'} onClose={() => setSheet(null)} title="Show which groups" size="sm">
        <OptionList value={filter} options={FILTERS} onPick={pick} />
      </Sheet>
      {sheet === 'create' && <CreateGroupSheet onClose={() => setSheet(null)} />}
    </div>
  )
}

function GroupCard({ entry }: { entry: GroupListEntry }) {
  const { L, person } = useAppData()
  const { id, group, summary } = entry
  const pairs = useMemo(() => myGroupPairs(L, id), [L, id])
  const members = id ? (L.members[id] ?? []) : []
  return (
    <Link to={`/groups/${id ?? NO_GROUP}`} className="card block p-4 transition-colors hover:border-line-strong hover:bg-surface-2">
      <span className="flex items-center gap-3">
        <span aria-hidden className="grid size-12 shrink-0 place-items-center rounded-lg bg-surface-3 text-2xl">
          {group.emoji}
        </span>
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 font-medium">{group.name}</span>
          <span className="block text-xs text-ink-3">
            <Money paise={summary.total} /> in total
          </span>
        </span>
        <Balance net={summary.myNet} owed="you are owed" />
      </span>
      {pairs.length > 0 && (
        <span className="mt-3 block space-y-0.5 border-t border-line pt-3 text-xs text-ink-3">
          {pairs.slice(0, 3).map((pr) => (
            <span key={pr.id} className="flex gap-1">
              <span className="truncate">{pr.amount > 0 ? `${person(pr.id).full_name} owes you` : `You owe ${person(pr.id).full_name}`}</span>
              <Money paise={pr.amount} className={cn('shrink-0', pr.amount > 0 ? 'text-good' : 'text-bad')} />
            </span>
          ))}
          {pairs.length > 3 && <span className="block">and {pairs.length - 3} more</span>}
        </span>
      )}
      {members.length > 0 && pairs.length === 0 && (
        <span className="mt-3 flex -space-x-2">
          {members.slice(0, 6).map((m) => (
            <Avatar key={m} id={m} size="sm" className="ring-2 ring-surface" />
          ))}
        </span>
      )}
    </Link>
  )
}
