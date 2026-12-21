/* The ledger, and everything every screen derives from it, computed once. */

import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Ledger, Profile, Uuid } from '@/domain/types'
import { friendBalances, overallNet, type FriendNet } from '@/domain/balances'
import { notifyAllows } from '@/domain/people'
import { useAuth } from './auth'
import { invalidateLedger, unreadKey, useLedger, useRealtime, useSignedUrls } from './ledger'
import { supabase } from './supabase'

export interface Person extends Profile {
  /** Their own name, when you have given them another. */
  real_name?: string
}

interface AppData {
  me: Uuid
  L: Ledger
  nets: Record<Uuid, FriendNet>
  total: number
  person: (id: Uuid) => Person
  /** "Asha", or "You". */
  firstName: (id: Uuid) => string
  avatarUrl: (path: string | null | undefined) => string | undefined
  unread: number
  refresh: () => Promise<unknown>
}

/** Whether a notification reaches the feed and the badge at all. */
export function showsNotification(profile: Profile | null, n: { type: string; actor_id: Uuid | null }, me: Uuid): boolean {
  return notifyAllows(profile, n.type) && (n.actor_id !== me || notifyAllows(profile, 'own_actions'))
}

const Ctx = createContext<AppData | null>(null)

const UNKNOWN = { email: '', avatar_emoji: '👤', avatar_path: null, upi_id: null }

/** Renders `fallback` until there is a ledger to show (cached or live). */
export function AppDataProvider({ children, fallback }: { children: ReactNode; fallback: (error: Error | null, retry: () => void) => ReactNode }) {
  const { user, profile } = useAuth()
  const me = user!.id
  const qc = useQueryClient()
  const { data, error, refetch } = useLedger(me)
  useRealtime(me)

  // By type rather than a bare count: a muted type must not light the badge.
  const { data: waiting } = useQuery({
    queryKey: unreadKey(me),
    queryFn: async () => {
      const { data, error } = await supabase.from('notifications').select('type, actor_id').eq('user_id', me).eq('is_read', false).limit(500)
      if (error) throw error
      return data
    },
  })
  const unread = useMemo(() => (waiting ?? []).filter((n) => showsNotification(profile, n, me)).length, [waiting, profile, me])

  // What you call them wins over what they call themselves. Applied here, so
  // lists, search and exports can never disagree about somebody's name.
  const L = useMemo<Ledger | null>(() => {
    if (!data) return null
    const people: Record<Uuid, Person> = { ...data.people }
    for (const [id, nick] of Object.entries(data.nicknames)) {
      if (people[id]) people[id] = { ...people[id], full_name: nick, real_name: people[id].full_name }
    }
    if (profile) people[me] = { ...people[me], ...profile }
    return { ...data, people }
  }, [data, profile, me])

  const paths = useMemo(() => Object.values(L?.people ?? {}).map((p) => p.avatar_path), [L])
  const urls = useSignedUrls('avatars', paths)
  const nets = useMemo(() => (L ? friendBalances(L) : {}), [L])

  const person = useCallback(
    (id: Uuid): Person => {
      const found = L?.people[id]
      if (id === me) return { ...UNKNOWN, ...found, id, full_name: 'You' }
      return found ?? { ...UNKNOWN, id, full_name: 'Someone' }
    },
    [L, me],
  )
  const firstName = useCallback((id: Uuid) => person(id).full_name.split(' ')[0], [person])
  const avatarUrl = useCallback((path: string | null | undefined) => (path ? urls[path] : undefined), [urls])
  const refresh = useCallback(() => invalidateLedger(qc, me), [qc, me])

  const value = useMemo(
    () => (L ? { me, L, nets, total: overallNet(nets), person, firstName, avatarUrl, unread, refresh } : null),
    [L, me, nets, person, firstName, avatarUrl, unread, refresh],
  )
  if (!value) return fallback(error, () => void refetch())
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useAppData() {
  const v = useContext(Ctx)
  if (!v) throw new Error('useAppData outside AppDataProvider')
  return v
}
