import { useAppData } from '@/lib/app-data'
import { cn } from '@/lib/cn'
import type { Paise, Uuid } from '@/domain/types'
import { Money } from '@/components/ui'

/** How much of a payment, or of all of them, went to each group. */
export function GroupParts({ parts, className }: { parts: { groupId: Uuid | null; paise: Paise; count?: number }[]; className?: string }) {
  const { L } = useAppData()
  return (
    <ul className={cn('space-y-1 text-sm text-ink-2', className)}>
      {parts.map((x) => {
        const g = x.groupId ? L.groups[x.groupId] : null
        return (
          <li key={x.groupId ?? 'none'} className="flex justify-between gap-3">
            <span className="min-w-0 truncate">
              {g ? `${g.emoji} ${g.name}` : x.groupId ? 'A group you left' : 'Not in a group'}
              {(x.count ?? 1) > 1 && <span className="text-ink-3"> · {x.count} payments</span>}
            </span>
            <Money paise={x.paise} className="shrink-0" />
          </li>
        )
      })}
    </ul>
  )
}
