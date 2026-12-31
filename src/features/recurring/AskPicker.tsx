import { useAppData } from '@/lib/app-data'
import type { Uuid } from '@/domain/types'
import { Avatar } from '@/components/Avatar'
import { Tick } from '@/features/groups/GroupForms'

/** Who is reminded to add the amount. */
export function AskPicker({ people, value, onChange }: { people: Uuid[]; value: Uuid[]; onChange: (next: Uuid[]) => void }) {
  const { person } = useAppData()
  return (
    <div role="group" aria-label="Who to remind" className="divide-y divide-line overflow-hidden rounded-lg border border-line">
      {people.map((id) => {
        const on = value.includes(id)
        return (
          <button
            key={id}
            type="button"
            role="checkbox"
            aria-checked={on}
            aria-label={`Remind ${person(id).full_name}`}
            className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-surface-2"
            onClick={() => onChange(on ? value.filter((x) => x !== id) : [...value, id])}
          >
            <Avatar id={id} size="sm" />
            <span className="line-clamp-2 min-w-0 flex-1 font-medium">{person(id).full_name}</span>
            <Tick on={on} />
          </button>
        )
      })}
    </div>
  )
}
