import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation, useMatch, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { BarChart3, Bell, CloudOff, Eye, EyeOff, Home, LifeBuoy, Moon, Plus, RefreshCw, Repeat, Search, Shield, Sun, UserRound, Users } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { useAuth } from '@/lib/auth'
import { cn } from '@/lib/cn'
import { flushOutbox } from '@/lib/ledger'
import { applyUpdate, setAppBadge, usePwa } from '@/lib/pwa'
import { resolvedTheme, usePrivacy, useTheme } from '@/lib/theme'
import { openAdd, openSearch } from '@/lib/ui-store'
import { NO_GROUP } from '@/domain/balances'
import { Avatar } from './Avatar'
import { Logo } from './Logo'
import { IconButton } from './ui'

interface NavItem {
  to: string
  label: string
  icon: typeof Home
  end?: boolean
}
const SIDE: NavItem[] = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/groups', label: 'Groups', icon: Users },
  { to: '/activity', label: 'Activity', icon: Bell },
  { to: '/insights', label: 'Insights', icon: BarChart3 },
  { to: '/recurring', label: 'Repeating', icon: Repeat },
  { to: '/account', label: 'Account', icon: UserRound },
]

const TITLES: Record<string, string> = {
  '/groups': 'Groups',
  '/activity': 'Activity',
  '/insights': 'Insights',
  '/account': 'Account',
  '/settings/notifications': 'Account',
  '/recurring': 'Repeating expenses',
  '/categories': 'Categories and budgets',
  '/trash': 'Trash',
  '/help': 'Help',
  '/admin': 'Admin',
}

export function Shell() {
  const { me, L, person, unread } = useAppData()
  const { isAdmin, profile } = useAuth()
  const [themePref, setTheme] = useTheme()
  const [privacy, setPrivacy] = usePrivacy()
  const { pathname } = useLocation()
  const friend = useMatch('/friends/:id')?.params.id
  const group = useMatch('/groups/:id/*')?.params.id
  const pwa = usePwa()

  // Adding from a friend's or a group's page starts with them in it.
  const add = () => openAdd(friend ? { friendId: friend } : group && group !== NO_GROUP ? { groupId: group } : {})
  useShortcuts(add)

  useEffect(() => setAppBadge(unread), [unread])
  useEffect(() => {
    // In braces: newer Chrome returns a promise from scrollTo, and React
    // would call whatever an effect returns.
    window.scrollTo({ top: 0 })
  }, [pathname])
  const title = TITLES[pathname] ?? ''
  useEffect(() => {
    document.title = title ? `${title} · SplittyWise` : 'SplittyWise'
  }, [title])

  const dark = resolvedTheme(themePref) === 'dark'
  const waiting = [...L.expenses, ...L.settlements].filter((x) => x.pending).length
  const PrivacyIcon = privacy ? EyeOff : Eye

  return (
    <div className="min-h-dvh md:flex">
      {/* ---------- desktop sidebar ---------- */}
      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col border-r border-line bg-bg-2/60 px-4 py-5 md:flex">
        <NavLink to="/" className="mb-6 flex items-center gap-2.5 px-2">
          <Logo className="size-9" />
          <span className="font-display text-lg font-semibold">SplittyWise</span>
        </NavLink>
        <button type="button" onClick={add} className="mb-5 flex h-11 items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-brand to-brand-2 font-semibold text-white shadow-lg shadow-brand/30 transition hover:brightness-110 active:scale-[0.98]">
          <Plus className="size-5" /> Add expense
          <kbd className="ml-1 rounded-md bg-white/20 px-1.5 text-[10px]">N</kbd>
        </button>
        <nav className="flex flex-col gap-1" aria-label="Main">
          {SIDE.map((n) => (
            <SideLink key={n.to} {...n} count={n.to === '/activity' ? unread : 0} />
          ))}
          {isAdmin && <SideLink to="/admin" label="Admin" icon={Shield} />}
          <SideLink to="/help" label="Help" icon={LifeBuoy} />
        </nav>
        <button type="button" onClick={openSearch} className="mt-4 flex items-center gap-2 rounded-2xl border border-line bg-surface px-3 py-2 text-sm text-ink-3 hover:text-ink-2">
          <Search className="size-4" /> Search
          <kbd className="ml-auto rounded-md border border-line px-1.5 text-[10px]">Ctrl K</kbd>
        </button>
        <div className="mt-auto flex items-center gap-1 rounded-2xl border border-line bg-surface p-2">
          <NavLink to="/account" className="flex min-w-0 flex-1 items-center gap-2.5">
            <Avatar id={me} size="sm" />
            <span className="truncate text-sm font-semibold">{profile?.full_name || person(me).full_name}</span>
          </NavLink>
          <IconButton label={privacy ? 'Show amounts' : 'Hide amounts'} className="size-8" onClick={() => setPrivacy(!privacy)}>
            <PrivacyIcon className="size-4" />
          </IconButton>
          <IconButton label={dark ? 'Light theme' : 'Dark theme'} className="size-8" onClick={() => setTheme(dark ? 'light' : 'dark')}>
            {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </IconButton>
        </div>
      </aside>

      {/* ---------- main column ---------- */}
      <div className="min-w-0 flex-1">
        <header className="pt-safe sticky top-0 z-30 border-b border-line bg-bg/80 backdrop-blur-xl md:static md:border-none md:bg-transparent md:backdrop-blur-none">
          <div className="mx-auto flex h-14 max-w-6xl items-center gap-1 px-4 md:h-16 md:px-8">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              {!title && <Logo className="size-8 md:hidden" />}
              {title ? <h1 className="truncate text-lg font-semibold md:text-2xl">{title}</h1> : <span className="font-display text-base font-semibold md:hidden">SplittyWise</span>}
            </div>
            <SyncChip me={me} waiting={waiting} />
            <IconButton label="Search" className="md:hidden" onClick={openSearch}>
              <Search className="size-5" />
            </IconButton>
            <IconButton label={privacy ? 'Show amounts' : 'Hide amounts'} className="md:hidden" onClick={() => setPrivacy(!privacy)}>
              <PrivacyIcon className="size-5" />
            </IconButton>
          </div>
        </header>

        {pwa.updateReady && (
          <div className="mx-auto max-w-6xl px-4 pt-3 md:px-8">
            <button type="button" onClick={applyUpdate} className="flex w-full items-center gap-2 rounded-2xl border border-brand/30 bg-brand/10 px-4 py-2.5 text-left text-sm text-brand-ink">
              <RefreshCw className="size-4" /> A new version is ready. <span className="ml-auto font-semibold">Reload</span>
            </button>
          </div>
        )}

        <main className="mx-auto max-w-6xl px-4 pt-4 pb-32 md:px-8 md:pb-12">
          <Outlet />
        </main>
      </div>

      {/* ---------- phone tab bar ---------- */}
      <nav className="pb-safe fixed inset-x-0 bottom-0 z-40 border-t border-line bg-bg/85 backdrop-blur-xl md:hidden" aria-label="Main">
        <div className="mx-auto grid h-16 max-w-md grid-cols-5 items-center px-2">
          <TabLink to="/" label="Home" icon={Home} end />
          <TabLink to="/groups" label="Groups" icon={Users} />
          <div className="flex justify-center">
            <button type="button" aria-label="Add expense" onClick={add} className="-mt-7 grid size-15 place-items-center rounded-[22px] bg-gradient-to-br from-brand to-brand-2 text-white shadow-xl shadow-brand/40 ring-4 ring-bg transition active:scale-90">
              <Plus className="size-7" strokeWidth={2.5} />
            </button>
          </div>
          <TabLink to="/activity" label="Activity" icon={Bell} count={unread} />
          <TabLink to="/account" label="Account" icon={UserRound} />
        </div>
      </nav>
    </div>
  )
}

/** n add · / or Ctrl+K search · ? help · g then a letter to go somewhere. */
function useShortcuts(add: () => void) {
  const navigate = useNavigate()
  useEffect(() => {
    let going = false
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        return openSearch()
      }
      const t = e.target as HTMLElement
      if (t.closest('input, textarea, select, [contenteditable="true"]') || e.metaKey || e.ctrlKey || e.altKey) return
      if (going) {
        going = false
        const to = { h: '/', g: '/groups', a: '/activity', i: '/insights', s: '/account' }[e.key]
        if (to) navigate(to)
      } else if (e.key === 'n') {
        e.preventDefault()
        add()
      } else if (e.key === '/') {
        e.preventDefault()
        openSearch()
      } else if (e.key === '?') navigate('/help')
      else if (e.key === 'g') {
        going = true
        setTimeout(() => (going = false), 1200)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate, add])
}

function SyncChip({ me, waiting }: { me: string; waiting: number }) {
  const online = useOnline()
  const qc = useQueryClient()
  if (online && !waiting) return null
  const Icon = online ? RefreshCw : CloudOff
  return (
    <button
      type="button"
      onClick={() => void flushOutbox(qc, me)}
      className={cn('inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold', online ? 'bg-warn/15 text-warn' : 'bg-bad/15 text-bad')}
      title={online ? 'Tap to sync now' : 'New expenses are kept on this device until you are back online'}
    >
      <Icon className="size-3.5" />
      {online ? `${waiting} to sync` : waiting ? `Offline · ${waiting} waiting` : 'Offline'}
    </button>
  )
}

const Count = ({ n, className }: { n: number; className?: string }) =>
  n > 0 ? <span className={cn('num grid h-5 min-w-5 place-items-center rounded-full bg-bad px-1.5 text-[11px] font-bold text-white', className)}>{n > 99 ? '99+' : n}</span> : null

function SideLink({ to, label, icon: Icon, end, count = 0 }: NavItem & { count?: number }) {
  return (
    <NavLink to={to} end={end} className={({ isActive }) => cn('flex items-center gap-3 rounded-2xl px-3 py-2.5 text-sm font-medium transition', isActive ? 'bg-brand/15 text-brand-ink' : 'text-ink-2 hover:bg-surface hover:text-ink')}>
      <Icon className="size-[18px]" /> {label}
      <Count n={count} className="ml-auto" />
    </NavLink>
  )
}

function TabLink({ to, label, icon: Icon, end, count = 0 }: NavItem & { count?: number }) {
  return (
    <NavLink to={to} end={end} className={({ isActive }) => cn('flex flex-col items-center gap-0.5 py-1 text-[11px] font-medium transition', isActive ? 'text-brand-ink' : 'text-ink-3')}>
      {({ isActive }) => (
        <>
          <span className={cn('relative grid h-7 w-12 place-items-center rounded-full transition', isActive && 'bg-brand/15')}>
            <Icon className="size-5" />
            <Count n={count} className="absolute -top-1 right-0" />
          </span>
          {label}
        </>
      )}
    </NavLink>
  )
}

function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const change = () => setOnline(navigator.onLine)
    window.addEventListener('online', change)
    window.addEventListener('offline', change)
    return () => {
      window.removeEventListener('online', change)
      window.removeEventListener('offline', change)
    }
  }, [])
  return online
}
