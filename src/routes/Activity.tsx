import { useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, CloudOff, SlidersHorizontal } from 'lucide-react'
import { showsNotification, useAppData } from '@/lib/app-data'
import { useAuth } from '@/lib/auth'
import { cn } from '@/lib/cn'
import { unreadKey } from '@/lib/ledger'
import { errorMessage, isOfflineError, supabase } from '@/lib/supabase'
import { timeAgo } from '@/lib/today'
import type { Notification } from '@/domain/types'
import { Button, Empty } from '@/components/ui'

const EMOJI: Record<string, string> = {
  friend_added: '👋',
  account_created: '🎉',
  group_added: '🏠',
  group_created: '🏠',
  group_deleted: '🗑️',
  expense_added: '🧾',
  expense_updated: '✏️',
  added_to_expense: '➕',
  expense_deleted: '🗑️',
  expense_restored: '♻️',
  settlement: '✅',
  settlement_undone: '↩️',
  settlement_confirmed: '🤝',
  settlement_declined: '🚫',
  settle_reminder: '📅',
  month_summary: '📊',
  recurring_posted: '🔁',
  recurring_failed: '⚠️',
  comment: '💬',
  nudge: '🔔',
  invite_accepted: '🤝',
}

// New this session. Opening the page marks everything read, so what was new
// is remembered or a repaint would lose it.
const fresh = new Set<string>()

export default function Activity() {
  const { me, L } = useAppData()
  const { profile } = useAuth()
  const qc = useQueryClient()
  const { data, error, refetch } = useQuery({
    queryKey: ['activity', me],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('notifications')
        .select('id, user_id, type, title, body, is_read, created_at, actor_id, group_id, expense_id')
        .eq('user_id', me)
        .order('created_at', { ascending: false })
        .limit(60)
      if (error) throw error
      return data as Notification[]
    },
  })

  // Opening the page is the read receipt.
  const marking = useRef(false)
  useEffect(() => {
    const unread = (data ?? []).filter((n) => !n.is_read)
    if (!unread.length || marking.current) return
    unread.forEach((n) => fresh.add(n.id))
    marking.current = true
    void supabase.rpc('mark_all_notifications_read').then(({ error }) => {
      marking.current = false
      if (error) return
      qc.setQueryData<Notification[]>(['activity', me], (rows) => rows?.map((n) => ({ ...n, is_read: true })))
      void qc.invalidateQueries({ queryKey: unreadKey(me) })
    })
  }, [data, me, qc])

  const rows = (data ?? []).filter((n) => showsNotification(profile, n, me))

  /** Most specific first: the expense, else the group, else who did it. */
  const target = (n: Notification) => {
    if (n.type === 'recurring_failed') return '/recurring'
    if (n.expense_id) return `/expense/${n.expense_id}`
    if (n.group_id) return `/groups/${n.group_id}`
    if (n.actor_id && n.actor_id !== me && L.friendIds.includes(n.actor_id)) return `/friends/${n.actor_id}`
    return null
  }

  const days: { label: string; rows: Notification[] }[] = []
  for (const n of rows) {
    const label = dayLabel(n.created_at)
    if (days[days.length - 1]?.label !== label) days.push({ label, rows: [] })
    days[days.length - 1].rows.push(n)
  }

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-3 flex justify-end">
        <Link to="/settings/notifications" className="chip">
          <SlidersHorizontal className="size-4" /> What reaches me
        </Link>
      </div>
      {!data && !error && (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="skeleton h-16" />
          ))}
        </div>
      )}
      {!data && error && (
        <div className="card">
          <Empty
            icon={<CloudOff className="size-6" />}
            title={isOfflineError(error) ? 'You are offline' : 'Could not load this'}
            action={
              <Button variant="secondary" onClick={() => void refetch()}>
                Try again
              </Button>
            }
          >
            {isOfflineError(error) ? 'Activity fills in when you are back online.' : errorMessage(error)}
          </Empty>
        </div>
      )}
      {data && !rows.length && (
        <div className="card">
          <Empty icon={<Bell className="size-6" />} title="Nothing yet">
            Expenses, payments and comments that involve you show up here.
          </Empty>
        </div>
      )}
      <div className="space-y-5">
        {days.map((d) => (
          <section key={d.label}>
            <h2 className="mb-2 px-1 text-xs font-semibold tracking-wide text-ink-3 uppercase">{d.label}</h2>
            <div className="card divide-y divide-line overflow-hidden">
              {d.rows.map((n) => (
                <Row key={n.id} n={n} to={target(n)} isNew={fresh.has(n.id) || !n.is_read} />
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

function Row({ n, to, isNew }: { n: Notification; to: string | null; isNew: boolean }) {
  const cls = cn('flex items-start gap-3 px-4 py-3', isNew && 'bg-brand/8')
  const body = (
    <>
      <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-2xl bg-surface-2 text-lg">
        {EMOJI[n.type] ?? '🔔'}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium break-words">{n.title}</span>
        {n.body && <span className="block text-sm break-words text-ink-3">{n.body}</span>}
      </span>
      <span className="flex shrink-0 items-center gap-1.5 text-xs text-ink-3">
        {timeAgo(n.created_at)}
        {isNew && <span className="size-2 rounded-full bg-brand" aria-label="new" />}
      </span>
    </>
  )
  return to ? (
    <Link to={to} className={cn(cls, 'transition hover:bg-surface-2')}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  )
}

function dayLabel(iso: string): string {
  const d = new Date(iso)
  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  const days = Math.ceil((midnight.getTime() - d.getTime()) / 86400000)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return 'This week'
  return d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
}
