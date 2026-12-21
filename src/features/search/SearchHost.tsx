import { useDeferredValue, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Search } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { closeSearch, useUi } from '@/lib/ui-store'
import { searchExpenses } from '@/domain/insights'
import { Avatar } from '@/components/Avatar'
import { ExpenseRow } from '@/components/rows'
import { Sheet } from '@/components/ui'

const SHOWN = 120

export function SearchHost() {
  return useUi().search ? <SearchSheet /> : null
}

function SearchSheet() {
  const { L, person } = useAppData()
  const [text, setText] = useState('')
  const q = useDeferredValue(text).trim()
  const ready = q.length >= 2

  const found = useMemo(() => (ready ? searchExpenses(L, q) : []), [L, q, ready])
  const places = useMemo(() => {
    if (!ready) return []
    const has = (s: string) => s.toLowerCase().includes(q.toLowerCase())
    return [
      ...L.friendIds.filter((id) => has(person(id).full_name)).map((id) => ({ to: `/friends/${id}`, label: person(id).full_name, face: <Avatar id={id} size="sm" /> })),
      ...Object.values(L.groups)
        .filter((g) => has(g.name))
        .map((g) => ({ to: `/groups/${g.id}`, label: g.name, face: <span aria-hidden>{g.emoji}</span> })),
    ].slice(0, 6)
  }, [L, q, ready, person])

  return (
    <Sheet open onClose={closeSearch} title="Search" size="lg">
      <label className="field sticky top-0 z-10 flex items-center gap-2">
        <Search className="size-4 shrink-0 text-ink-3" />
        <input className="w-full min-w-0 bg-transparent outline-none focus-visible:outline-none" type="search" autoComplete="off" data-autofocus placeholder="Dinner, Asha, Goa, 450" aria-label="Search expenses" value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      {/* Following any result leaves the search. */}
      <div onClick={(e) => (e.target as HTMLElement).closest('a') && closeSearch()}>
        {places.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {places.map((p) => (
              <Link key={p.to} to={p.to} className="chip">
                {p.face} {p.label}
              </Link>
            ))}
          </div>
        )}
        <p className="mt-3 px-1 text-xs text-ink-3" aria-live="polite">
          {!ready
            ? 'By description, person, group, category, note or amount.'
            : !found.length
              ? 'No expenses match that.'
              : `${found.length} ${found.length === 1 ? 'expense' : 'expenses'}${found.length > SHOWN ? `, showing the first ${SHOWN}` : ''}`}
        </p>
        {found.length > 0 && (
          <div className="mt-2 divide-y divide-line overflow-hidden rounded-2xl border border-line">
            {found.slice(0, SHOWN).map((e) => (
              <ExpenseRow key={e.id} e={e} showGroup />
            ))}
          </div>
        )}
      </div>
    </Sheet>
  )
}
