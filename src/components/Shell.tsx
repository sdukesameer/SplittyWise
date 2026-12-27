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
      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col border-r border-line bg-bg-2 px-4 py-6 md:flex">
        <NavLink to="/" className="mb-6 flex items-center gap-2.5 px-2">
          <Logo className="size-8" />
          <span className="text-lg font-medium">SplittyWise</span>
        </NavLink>
        <button type="button" onClick={add} className="mb-4 flex h-10 items-center justify-center gap-2 rounded-lg bg-brand text-sm font-medium text-on-brand transition-colors hover:bg-brand/90">
          <Plus className="size-4.5" /> Add expense
          <kbd className="ml-1 rounded border border-current/30 px-1 font-sans text-[11px] leading-4">N</kbd>
        </button>
        <nav className="flex flex-col gap-0.5" aria-label="Main">
          {SIDE.map((n) => (
            <SideLink key={n.to} {...n} count={n.to === '/activity' ? unread : 0} />
          ))}
          {isAdmin && <SideLink to="/admin" label="Admin" icon={Shield} />}
          <SideLink to="/help" label="Help" icon={LifeBuoy} />
        </nav>
        <button type="button" onClick={openSearch} className="mt-4 flex h-9 items-center gap-2 rounded-lg border border-line bg-surface px-3 text-sm text-ink-3 hover:text-ink-2">
          <Search className="size-4" /> Search
          <kbd className="ml-auto rounded border border-line-strong px-1 font-sans text-[11px] leading-4">Ctrl K</kbd>
        </button>
        <div className="mt-auto flex items-center gap-1 rounded-lg border border-line bg-surface p-2">
          <NavLink to="/account" className="flex min-w-0 flex-1 items-center gap-2.5">
            <Avatar id={me} size="sm" />
            <span className="truncate text-sm font-medium">{profile?.full_name || person(me).full_name}</span>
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
        <header className="pt-safe sticky top-0 z-30 border-b border-line bg-bg md:static md:border-none">
          <div className={cn('mx-auto flex h-14 max-w-6xl items-center gap-1 px-4 md:px-8', title ? 'md:h-16' : 'md:h-10')}>
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              {!title && <Logo className="size-8 md:hidden" />}
              {title ? <h1 className="truncate text-lg font-medium md:text-2xl">{title}</h1> : <span className="text-base font-medium md:hidden">SplittyWise</span>}
            </div>
            <SyncChip me={me} waiting={waiting} />
            <IconButton label="Search" className="md:hidden" onClick={openSearch}>
              <Search className="size-4.5" />
            </IconButton>
            <IconButton label={privacy ? 'Show amounts' : 'Hide amounts'} className="md:hidden" onClick={() => setPrivacy(!privacy)}>
              <PrivacyIcon className="size-4.5" />
            </IconButton>
          </div>
        </header>

        {pwa.updateReady && (
          <div className="mx-auto max-w-6xl px-4 pt-3 md:px-8">
            <button type="button" onClick={applyUpdate} className="flex w-full items-center gap-2 rounded-lg border border-line-strong bg-surface px-4 py-2.5 text-left text-sm">
              <RefreshCw className="size-4" /> A new version is ready. <span className="ml-auto font-medium text-brand-ink">Reload</span>
            </button>
          </div>
        )}

        <main className="mx-auto max-w-6xl px-4 pt-4 pb-32 md:px-8 md:pb-12">
          <Outlet />
        </main>
      </div>

      {/* ---------- phone tab bar ---------- */}
      <nav className="pb-safe fixed inset-x-0 bottom-0 z-40 border-t border-line bg-bg md:hidden" aria-label="Main">
        <div className="mx-auto grid h-16 max-w-md grid-cols-5 items-center px-2">
          <TabLink to="/" label="Home" icon={Home} end />
          <TabLink to="/groups" label="Groups" icon={Users} />
          <div className="flex justify-center">
            <button type="button" aria-label="Add expense" onClick={add} className="grid size-12 place-items-center rounded-xl bg-brand text-on-brand transition-colors hover:bg-brand/90">
              <Plus className="size-6" />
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
      className={cn('inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs', online ? 'bg-warn/10 text-warn' : 'bg-bad/10 text-bad')}
      title={online ? 'Tap to sync now' : 'New expenses are kept on this device until you are back online'}
    >
      <Icon className="size-3.5" />
      {online ? `${waiting} to sync` : waiting ? `Offline · ${waiting} waiting` : 'Offline'}
    </button>
  )
}

const shown = (n: number) => (n > 99 ? '99+' : n)

function SideLink({ to, label, icon: Icon, end, count = 0 }: NavItem & { count?: number }) {
  return (
    <NavLink to={to} end={end} className={({ isActive }) => cn('flex h-9 items-center gap-2.5 rounded-lg px-3 text-sm transition-colors', isActive ? 'bg-surface-3 text-ink' : 'text-ink-2 hover:bg-surface-2 hover:text-ink')}>
      <Icon className="size-4.5" /> {label}
      {count > 0 && <span className="num ml-auto text-xs font-medium text-brand-ink">{shown(count)}</span>}
    </NavLink>
  )
}

function TabLink({ to, label, icon: Icon, end, count = 0 }: NavItem & { count?: number }) {
  return (
    <NavLink to={to} end={end} className={({ isActive }) => cn('flex h-12 flex-col items-center justify-center gap-1 text-xs transition-colors', isActive ? 'text-brand-ink' : 'text-ink-3')}>
      <span className="relative">
        <Icon className="size-5" />
        {count > 0 && <span className="num absolute -top-1.5 left-3 grid h-4 min-w-4 place-items-center rounded-full bg-brand px-1 text-[11px] leading-none font-medium text-on-brand">{shown(count)}</span>}
      </span>
      {label}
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
