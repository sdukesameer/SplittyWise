import { useState } from 'react'
import { Plus } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { today } from '@/lib/today'
import { budgetStatus, categoryList, type CategoryEntry } from '@/domain/budgets'
import { monthLabel } from '@/domain/dates'
import { BudgetLines } from '@/features/categories/BudgetLines'
import { categoryEmoji, EditCategorySheet, NewCategorySheet } from '@/features/categories/CategorySheets'
import { BackBar } from '@/components/BackBar'
import { Button, Money, SectionTitle } from '@/components/ui'

export default function Categories() {
  const { L } = useAppData()
  const [editing, setEditing] = useState<CategoryEntry | null>(null)
  const [adding, setAdding] = useState(false)
  const month = today().slice(0, 7)
  const all = categoryList(L)
  const lines = budgetStatus(L, month)
  const custom = all.filter((c) => c.custom)

  const list = (rows: CategoryEntry[]) => (
    <div className="card divide-y divide-line overflow-hidden">
      {rows.map((c) => {
        const s = lines.find((x) => x.name === c.name)
        return (
          <button key={c.name} type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2" onClick={() => setEditing(c)}>
            <span aria-hidden className="grid size-10 place-items-center rounded-lg bg-surface-2 text-lg">
              {categoryEmoji(c)}
            </span>
            <span className="min-w-0 flex-1 truncate font-medium">{c.name}</span>
            <span className="text-sm text-ink-3">
              {c.budget ? (
                <>
                  <Money paise={s?.spent ?? 0} className={s?.over ? 'font-medium text-bad' : 'text-ink'} /> of <Money paise={c.budget} />
                </>
              ) : (
                'Set a cap'
              )}
            </span>
          </button>
        )
      })}
    </div>
  )

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <BackBar to="/account" label="Account" />
      <section className="card card-pad">
        <h2 className="mb-3 font-medium">{lines.length ? monthLabel(month + '-01') : 'No budgets yet'}</h2>
        {lines.length ? <BudgetLines lines={lines} /> : <p className="text-sm text-ink-3">Tap a category to cap what you spend on it each month. Only you see your caps.</p>}
      </section>
      <section>
        <SectionTitle
          action={
            <Button size="sm" variant="soft" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
              New
            </Button>
          }
        >
          Your own
        </SectionTitle>
        {custom.length ? list(custom) : <p className="px-1 text-sm text-ink-3">None yet. Add one for anything the list below does not cover.</p>}
      </section>
      <section>
        <SectionTitle>Built in</SectionTitle>
        {list(all.filter((c) => !c.custom))}
      </section>
      {editing && <EditCategorySheet key={editing.name} entry={editing} onClose={() => setEditing(null)} />}
      {adding && <NewCategorySheet onClose={() => setAdding(false)} />}
    </div>
  )
}
