import { useQuery, useQueryClient } from '@tanstack/react-query'
import { RotateCcw, Trash2 } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { confirmDialog } from '@/lib/confirm'
import { errorMessage, supabase } from '@/lib/supabase'
import { toast } from '@/lib/toast'
import { formatDate } from '@/domain/dates'
import { toPaise } from '@/domain/money'
import type { Expense } from '@/domain/types'
import { BackBar } from '@/components/BackBar'
import { Empty, IconButton, Money, Spinner } from '@/components/ui'
import { setDeleted } from './Expense'

const daysLeft = (deletedAt: string) => Math.max(0, 30 - Math.floor((Date.now() - new Date(deletedAt).getTime()) / 86400000))

export default function Trash() {
  const { L, me, refresh } = useAppData()
  const qc = useQueryClient()
  const key = ['trash', me]
  const { data, error } = useQuery({
    queryKey: key,
    staleTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase.from('expenses').select('id, group_id, amount, description, emoji, expense_date, deleted_at').not('deleted_at', 'is', null).order('deleted_at', { ascending: false }).limit(200)
      if (error) throw error
      return data as (Pick<Expense, 'id' | 'group_id' | 'amount' | 'description' | 'emoji' | 'expense_date'> & { deleted_at: string })[]
    },
  })
  const reload = () => qc.invalidateQueries({ queryKey: key })

  const restore = async (id: string) => {
    const problem = await setDeleted(id, false)
    if (problem) return toast(problem, 'error')
    await Promise.all([reload(), refresh()])
    toast('Restored')
  }
  const purge = async (id: string, name: string, left: number) => {
    const ok = await confirmDialog({
      title: `Delete "${name}" for good?`,
      message: `This cannot be undone. It would go on its own in ${left} ${left === 1 ? 'day' : 'days'} anyway.`,
      confirmLabel: 'Delete for good',
      danger: true,
    })
    if (!ok) return
    const { error } = await supabase.from('expenses').delete().eq('id', id)
    if (error) return toast(error.message, 'error')
    await reload()
    toast('Gone')
  }

  return (
    <div className="mx-auto max-w-2xl">
      <BackBar to="/account" label="Account" />
      <p className="mb-4 px-1 text-sm text-ink-3">Deleted expenses wait here for thirty days. They count towards no balance meanwhile.</p>
      <div className="card divide-y divide-line overflow-hidden">
        {error ? (
          <Empty title="Could not load the trash">{errorMessage(error)}</Empty>
        ) : !data ? (
          <div className="grid h-32 place-items-center">
            <Spinner />
          </div>
        ) : (
          !data.length && <Empty icon={<Trash2 className="size-6" />} title="Trash is empty" />
        )}
        {data?.map((e) => {
          const left = daysLeft(e.deleted_at)
          const group = e.group_id && L.groups[e.group_id]
          return (
            <div key={e.id} className="flex items-center gap-3 px-4 py-3">
              <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-lg bg-surface-2 text-lg">
                {e.emoji || '🧾'}
              </span>
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 break-words font-medium">{e.description}</span>
                <span className="block truncate text-xs text-ink-3">
                  {formatDate(e.expense_date)}
                  {group && ` · ${group.name}`} · {left ? `${left} ${left === 1 ? 'day' : 'days'} left` : 'going today'}
                </span>
              </span>
              <Money paise={toPaise(e.amount)} className="text-sm font-medium" />
              <span className="flex">
                <IconButton label={`Restore ${e.description}`} className="size-9" onClick={() => restore(e.id)}>
                  <RotateCcw className="size-4" />
                </IconButton>
                <IconButton label={`Delete ${e.description} for good`} className="size-9 hover:text-bad" onClick={() => purge(e.id, e.description, left)}>
                  <Trash2 className="size-4" />
                </IconButton>
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
