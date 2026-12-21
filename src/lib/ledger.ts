/* ---------------------------------------------------------------------------
   The ledger — everything one person can see, loaded together

   Balances are never stored: every figure on screen is derived from this one
   object, so two screens can never disagree. RLS decides what comes back.

   - Loaded once and kept in TanStack Query under ['ledger', uid].
   - Anything queued offline is merged in, marked pending, so a balance is
     right the moment you add something with no signal.
   - The last good copy is kept in IndexedDB, so the app opens with numbers
     on a bad connection instead of a spinner.
   - A realtime subscription on your notifications refetches when somebody
     else changes something you are part of.
   --------------------------------------------------------------------------- */

import { useEffect } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { supabase, isOfflineError, errorMessage } from './supabase'
import { queued, dequeue, readCachedLedger, writeCachedLedger } from './outbox'
import { toast } from './toast'
import type { Expense, Ledger, Profile, Settlement, Uuid } from '@/domain/types'

export const ledgerKey = (uid: string) => ['ledger', uid] as const
export const unreadKey = (uid: string) => ['unread', uid] as const

const EXPENSE_COLUMNS =
  'id, group_id, payer_id, amount, description, emoji, category, split_mode, notes, items, ' +
  'expense_date, created_at, created_by, expense_splits(user_id, amount), expense_payers(user_id, amount)'

async function fetchLedger(me: Uuid): Promise<Ledger> {
  const [friendRes, expRes, setRes, grpRes, memRes, catRes, nickRes, presetRes] = await Promise.all([
    supabase.from('friendships').select('user_a, user_b'),
    // Live rows only: deleted ones wait thirty days in Trash but must not
    // touch a balance meanwhile.
    supabase.from('expenses').select(EXPENSE_COLUMNS).is('deleted_at', null).order('expense_date', { ascending: false }),
    supabase
      .from('settlements')
      .select('id, group_id, from_user, to_user, amount, note, settled_on, created_by, created_at, deleted_at')
      .is('deleted_at', null)
      .order('settled_on', { ascending: false }),
    supabase.from('groups').select('id, name, emoji, group_type, simplify_debts, cover_path, whiteboard, settle_up_day, rounding, created_by, created_at'),
    supabase.from('group_members').select('group_id, user_id, role, default_split_mode'),
    supabase.from('user_categories').select('id, user_id, name, emoji, budget_paise, is_custom, sort_order').order('sort_order'),
    supabase.from('nicknames').select('user_id, other_id, nickname'),
    supabase.from('split_presets').select('id, user_id, group_id, name, mode, config'),
  ])
  const firstError = friendRes.error || expRes.error || setRes.error || grpRes.error || memRes.error
  if (firstError) throw firstError

  const friendIds = (friendRes.data ?? []).map((f) => (f.user_a === me ? f.user_b : f.user_a))
  const expenses = (expRes.data ?? []) as unknown as Expense[]
  const settlements = (setRes.data ?? []) as Settlement[]

  // Anyone appearing anywhere needs a name — a group can hold someone you
  // have not befriended directly.
  const involved = new Set<Uuid>(friendIds)
  for (const e of expenses) {
    involved.add(e.payer_id)
    e.expense_splits?.forEach((s) => involved.add(s.user_id))
    e.expense_payers?.forEach((s) => involved.add(s.user_id))
  }
  for (const s of settlements) {
    involved.add(s.from_user)
    involved.add(s.to_user)
  }
  for (const m of memRes.data ?? []) involved.add(m.user_id)
  involved.add(me)

  const profRes = await supabase
    .from('profiles')
    .select('id, full_name, email, avatar_emoji, upi_id, avatar_path')
    .in('id', [...involved])
  // A profile we may not read shows as "Someone" rather than breaking the screen.
  const people: Record<Uuid, Profile> = {}
  for (const p of (profRes.data ?? []) as Profile[]) people[p.id] = p

  const groups: Ledger['groups'] = {}
  for (const g of grpRes.data ?? []) groups[g.id] = g as Ledger['groups'][string]
  const members: Record<Uuid, Uuid[]> = {}
  for (const m of memRes.data ?? []) (members[m.group_id] ??= []).push(m.user_id)

  const nicknames: Record<Uuid, string> = {}
  for (const n of nickRes.data ?? []) if (n.user_id === me) nicknames[n.other_id] = n.nickname

  return {
    me,
    people,
    friendIds,
    groups,
    members,
    memberRows: (memRes.data ?? []) as Ledger['memberRows'],
    expenses,
    settlements,
    // Categories, nicknames and presets are conveniences: a failure degrades.
    categories: (catRes.error ? [] : catRes.data ?? []) as Ledger['categories'],
    nicknames,
    presets: (presetRes.error ? [] : presetRes.data ?? []) as Ledger['presets'],
  }
}

/** Put anything waiting in the outbox into a freshly loaded ledger. */
async function withPending(L: Ledger): Promise<Ledger> {
  const rows = await queued()
  if (!rows.length) return L
  const expenses = [...L.expenses]
  const settlements = [...L.settlements]
  for (const r of rows) {
    if (!r.optimistic) continue
    if (r.kind === 'create_expense' && !expenses.some((e) => e.id === r.id)) expenses.unshift(r.optimistic as Expense)
    if (r.kind === 'settlement' && !settlements.some((s) => s.id === r.id)) settlements.unshift(r.optimistic as Settlement)
  }
  return { ...L, expenses, settlements }
}

export function useLedger(me: Uuid) {
  const query = useQuery({
    queryKey: ledgerKey(me),
    queryFn: async () => {
      try {
        const L = await fetchLedger(me)
        void writeCachedLedger(me, L)
        return withPending(L)
      } catch (err) {
        // No signal: the last good copy beats a spinner.
        if (isOfflineError(err)) {
          const cached = await readCachedLedger<Ledger>(me)
          if (cached) return withPending(cached)
        }
        throw err
      }
    },
    staleTime: 20_000,
  })
  return query
}

/** Refetch everything a write could have changed. */
export function invalidateLedger(qc: QueryClient, me: Uuid) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: ledgerKey(me) }),
    qc.invalidateQueries({ queryKey: unreadKey(me) }),
    qc.invalidateQueries({ queryKey: ['activity', me] }),
  ])
}

/* ---- sending what was queued offline ---- */

let flushing = false

export async function flushOutbox(qc: QueryClient, me: Uuid, quiet = false) {
  if (flushing || !navigator.onLine) return
  const rows = await queued()
  if (!rows.length) return
  flushing = true
  let sent = 0
  try {
    for (const entry of rows) {
      let error: unknown = null
      try {
        const res =
          entry.kind === 'create_expense'
            ? await supabase.rpc('create_expense', entry.args)
            : await supabase.from('settlements').insert(entry.args)
        error = res.error
      } catch (thrown) {
        error = thrown
      }
      if (!error) {
        await dequeue(entry.id)
        sent++
        continue
      }
      // Still offline: stop and keep the queue in order.
      if (isOfflineError(error)) break
      // Refused — a deleted group, someone removed, an amount that no longer
      // adds up. Retrying forever would block everything behind it.
      await dequeue(entry.id)
      const what = (entry.args.p_description as string) || 'a payment'
      toast(`Could not sync "${what}": ${errorMessage(error, 'rejected')}`, 'error')
    }
  } finally {
    flushing = false
  }
  await invalidateLedger(qc, me)
  if (sent && !quiet) toast(sent === 1 ? 'Synced 1 saved entry' : `Synced ${sent} saved entries`, 'success')
}

/* ---- realtime: somebody else changed something you are part of ---- */

// Everything that changes no figures. Anything else, including a type added
// later, refetches: a needless fetch is cheaper than a stale balance.
const QUIET_TYPES = ['comment', 'nudge', 'settle_reminder', 'month_summary', 'weekly_summary', 'recurring_failed', 'account_created']

export function useRealtime(me: Uuid | undefined) {
  const qc = useQueryClient()
  useEffect(() => {
    if (!me) return
    const channel = supabase
      .channel('sw-notifications-' + me)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'notifications', filter: 'user_id=eq.' + me },
        (payload) => {
          const n = (payload.new ?? {}) as { type?: string; title?: string; is_read?: boolean }
          void qc.invalidateQueries({ queryKey: unreadKey(me) })
          void qc.invalidateQueries({ queryKey: ['activity', me] })
          if (n.title && !n.is_read) toast(n.title)
          if (n.type && !QUIET_TYPES.includes(n.type)) void qc.invalidateQueries({ queryKey: ledgerKey(me) })
        },
      )
      .subscribe()

    let last = 0
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < 4000) return
      last = Date.now()
      void invalidateLedger(qc, me)
      void flushOutbox(qc, me, true)
    }
    const onOnline = () => void flushOutbox(qc, me)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onOnline)
    void flushOutbox(qc, me, true)
    return () => {
      void supabase.removeChannel(channel)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onOnline)
    }
  }, [me, qc])
}

/* ---- private pictures: avatars and group covers ---- */

const SIGNED_FOR = 3600
const signed = new Map<string, { url: string; until: number }>()

/** Signed URLs for storage paths, batched and cached for most of their life. */
export function useSignedUrls(bucket: string, paths: (string | null | undefined)[]) {
  const wanted = [...new Set(paths.filter((p): p is string => !!p))].sort()
  const { data } = useQuery({
    queryKey: ['signed', bucket, wanted.join('|')],
    enabled: wanted.length > 0,
    staleTime: (SIGNED_FOR - 300) * 1000,
    queryFn: async () => {
      const now = Date.now()
      const missing = wanted.filter((p) => (signed.get(bucket + p)?.until ?? 0) <= now)
      if (missing.length) {
        const res = await supabase.storage.from(bucket).createSignedUrls(missing, SIGNED_FOR)
        for (const row of res.data ?? []) {
          if (row.signedUrl && row.path) signed.set(bucket + row.path, { url: row.signedUrl, until: now + (SIGNED_FOR - 300) * 1000 })
        }
      }
      const out: Record<string, string> = {}
      for (const p of wanted) {
        const hit = signed.get(bucket + p)
        if (hit) out[p] = hit.url
      }
      return out
    },
  })
  return data ?? {}
}
