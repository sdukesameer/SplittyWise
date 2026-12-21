import type { BudgetLine } from '@/domain/budgets'
import { Money, Progress } from '@/components/ui'

export function BudgetLines({ lines }: { lines: BudgetLine[] }) {
  return (
    <div className="space-y-3.5">
      {lines.map((s) => (
        <div key={s.name}>
          <div className="mb-1.5 flex justify-between gap-3 text-sm">
            <span className="truncate font-medium">{s.name}</span>
            <span className={s.over ? 'text-bad' : 'text-ink-3'}>
              <Money paise={s.left} /> {s.over ? 'over' : 'left'}
            </span>
          </div>
          <Progress value={s.budget ? s.spent / s.budget : 0} />
        </div>
      ))}
    </div>
  )
}
