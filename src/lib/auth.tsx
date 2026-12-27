import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Session, User } from '@supabase/supabase-js'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from './supabase'
import { incoming } from './legacy-links'
import type { Profile } from '@/domain/types'

/** Before my_profile() exists in the database. Delete once it is applied. */
const PROFILE_COLUMNS =
  'id, full_name, email, avatar_emoji, avatar_path, upi_id, notify_prefs, ui_prefs, email_notify, email_cadence, email_hour, is_admin'

interface AuthState {
  ready: boolean
  session: Session | null
  user: User | null
  profile: Profile | null
  /** Arrived through a password-recovery link: a new password must be set first. */
  recovery: boolean
  isAdmin: boolean
  /** Write to your own profiles row; the screen updates at once. */
  saveProfile: (patch: Partial<Profile>) => Promise<string | null>
  reloadProfile: () => Promise<unknown>
  passwordChanged: () => void
  signOut: () => Promise<void>
}

const Ctx = createContext<AuthState | null>(null)

/* Things to do while still signed in, before the session goes (forget this
   device's push subscription, so the next person here does not get your
   notifications). Registered by features, to keep this file free of them. */
const beforeSignOut = new Set<() => Promise<void> | void>()
export function onBeforeSignOut(fn: () => Promise<void> | void) {
  beforeSignOut.add(fn)
  return () => {
    beforeSignOut.delete(fn)
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const [ready, setReady] = useState(false)
  const [session, setSession] = useState<Session | null>(null)
  const [recovery, setRecovery] = useState(incoming.recovery)
  const [profile, setProfile] = useState<Profile | null>(null)

  const user = session?.user ?? null
  const userId = user?.id

  useEffect(() => {
    let alive = true
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!alive) return
        setSession(data.session)
        setReady(true)
      })
      .catch(() => alive && setReady(true))
    const { data: sub } = supabase.auth.onAuthStateChange((event, next) => {
      if (event === 'PASSWORD_RECOVERY') setRecovery(true)
      if (event === 'SIGNED_OUT') {
        setRecovery(false)
        setProfile(null)
        qc.clear()
      }
      setSession(next)
      setReady(true)
    })
    return () => {
      alive = false
      sub.subscription.unsubscribe()
    }
  }, [qc])

  const reloadProfile = useCallback(async () => {
    if (!userId) return false
    // Your own row, with the settings only you need.
    let { data, error } = await supabase.rpc('my_profile')
    if (error?.code === 'PGRST202') ({ data, error } = await supabase.from('profiles').select(PROFILE_COLUMNS).eq('id', userId).maybeSingle())
    if (data) setProfile(data as Profile)
    return !!data
  }, [userId])

  useEffect(() => {
    if (!userId) return
    // Opening on a weak signal often loses the first request. Keep trying
    // rather than run without this person's settings until the next launch.
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const load = async (wait: number) => {
      const ok = await reloadProfile().catch(() => false)
      if (!ok && !stopped) timer = setTimeout(() => void load(Math.min(wait * 2, 60_000)), wait)
    }
    void load(2000)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [userId, reloadProfile])

  const loaded = !!profile
  const saveProfile = useCallback(
    async (patch: Partial<Profile>) => {
      if (!userId) return 'Not signed in'
      // Settings are saved as a whole. Before the old ones are here, one
      // switch would be saved over all of them.
      if (!loaded) return 'Your settings have not loaded yet. Try again in a moment.'
      setProfile((p) => (p ? { ...p, ...patch } : p))
      const { error } = await supabase
        .from('profiles')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', userId)
      if (error) {
        await reloadProfile()
        return error.message
      }
      void qc.invalidateQueries({ queryKey: ['ledger'] })
      return null
    },
    [userId, loaded, reloadProfile, qc],
  )

  const passwordChanged = useCallback(() => setRecovery(false), [])

  const signOut = useCallback(async () => {
    for (const fn of beforeSignOut) {
      try {
        await fn()
      } catch {
        /* best effort */
      }
    }
    await supabase.auth.signOut().catch(() => undefined)
    qc.clear()
  }, [qc])

  const value = useMemo<AuthState>(
    () => ({
      ready,
      session,
      user,
      profile,
      recovery,
      isAdmin: !!profile?.is_admin,
      saveProfile,
      reloadProfile,
      passwordChanged,
      signOut,
    }),
    [ready, session, user, profile, recovery, saveProfile, reloadProfile, passwordChanged, signOut],
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useAuth() {
  const v = useContext(Ctx)
  if (!v) throw new Error('useAuth outside AuthProvider')
  return v
}

/** For components that only render signed in. */
export function useUser(): User {
  const { user } = useAuth()
  if (!user) throw new Error('useUser while signed out')
  return user
}
