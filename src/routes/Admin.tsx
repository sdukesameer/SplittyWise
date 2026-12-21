import { useDeferredValue, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Mail, Search } from 'lucide-react'
import { callFunction } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { cn } from '@/lib/cn'
import { confirmDialog } from '@/lib/confirm'
import { errorMessage, supabase } from '@/lib/supabase'
import { toast } from '@/lib/toast'
import { timeAgo } from '@/lib/today'
import { money, toPaise } from '@/domain/money'
import { SettingRow, SettingsSection } from '@/components/Section'
import { Button, Empty, Field, Segmented, Sheet, Spinner, Switch } from '@/components/ui'

/* Two kinds of operation. Reads and most writes go to the admin_* functions
   in Postgres as yourself: each checks is_admin on its first line, so hiding
   this page is a courtesy, not the lock. Anything touching sign-in goes
   through /.netlify/functions/admin, which holds the service key. */

interface Stats {
  users: number
  admins: number
  banned: number
  active_7d: number
  active_30d: number
  expenses: number
  expenses_binned: number
  volume_paise: number
  groups: number
  groups_reminding: number
  settlements: number
  settled_paise: number
  errors_24h: number
  errors_total: number
  db_bytes: number
  kept_bytes: number
  audit_rows: number
  signups_enabled: boolean
  invite_only: boolean
  allowed_emails: number
  timezone: string
  local_now: string
  reminders_scheduled: boolean
  recurring_scheduled: boolean
  series: { day: string; signups: number; expenses: number; errors: number }[] | null
}
interface UserRow {
  id: string
  full_name: string | null
  email: string
  is_admin: boolean
  banned: boolean
  expenses: number
  groups: number
  created_at: string
  last_write: string | null
}
interface UserDetail {
  profile: { id: string; full_name: string | null; email: string; is_admin: boolean; upi_id: string | null; created_at: string }
  groups: { id: string; emoji: string; name: string; members: number }[] | null
  friends: { name: string | null; email: string }[] | null
  expenses: { id: string; emoji: string | null; description: string; amount: string; share: string | null; date: string; deleted_at: string | null }[] | null
  settlements: { from_user: string; amount: string; on: string; note: string | null }[] | null
  errors: { message: string }[] | null
}
interface Lists {
  banned: { email: string; reason: string | null; at: string; by: string | null; has_account: boolean }[] | null
  allowed: { email: string; note: string | null; at: string; signed_up: boolean }[] | null
}

async function rpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(name, args)
  if (error) throw new Error(error.message)
  return data as T
}

const n = (v: number | null | undefined) => (Number(v) || 0).toLocaleString('en-IN')
const ago = (iso: string | null) => (iso ? timeAgo(iso) : 'never')
const size = (b: number) => (b >= 1 << 30 ? `${(b / (1 << 30)).toFixed(1)} GB` : b >= 1 << 20 ? `${Math.round(b / (1 << 20))} MB` : `${Math.round((b || 0) / 1024)} kB`)

const useAdmin = <T,>(key: unknown[], load: () => Promise<T>) => useQuery({ queryKey: ['admin', ...key], queryFn: load, staleTime: 0 })

/** Runs something, says how it went, and reloads the console. */
function useAct() {
  const qc = useQueryClient()
  return async (work: () => Promise<unknown>, said: string): Promise<boolean> => {
    try {
      const out = (await work()) as { message?: string } | null
      toast(out?.message || said)
      await qc.invalidateQueries({ queryKey: ['admin'] })
      return true
    } catch (err) {
      toast(errorMessage(err), 'error')
      return false
    }
  }
}

type Tab = 'overview' | 'people' | 'access' | 'failures' | 'trail'

export default function Admin() {
  const { isAdmin, profile } = useAuth()
  const [tab, setTab] = useState<Tab>('overview')
  if (!profile) return <Loading />
  if (!isAdmin)
    return (
      <div className="card mx-auto max-w-md">
        <Empty title="Admins only">This account is not an administrator.</Empty>
      </div>
    )
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="rail">
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { value: 'overview', label: 'Overview' },
            { value: 'people', label: 'People' },
            { value: 'access', label: 'Access' },
            { value: 'failures', label: 'Failures' },
            { value: 'trail', label: 'Audit trail' },
          ]}
        />
      </div>
      {tab === 'overview' && <Overview />}
      {tab === 'people' && <People />}
      {tab === 'access' && <Access />}
      {tab === 'failures' && <Failures />}
      {tab === 'trail' && <Trail />}
    </div>
  )
}

const Loading = () => (
  <div className="grid h-40 place-items-center">
    <Spinner />
  </div>
)
const Failed = ({ error }: { error: unknown }) => (
  <div className="card">
    <Empty title="Could not load this">{errorMessage(error)}</Empty>
  </div>
)

function Item({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium break-words">{title}</p>
        {sub && <p className="text-xs break-words text-ink-3">{sub}</p>}
      </div>
      {children}
    </div>
  )
}
const Pill = ({ bad, children }: { bad?: boolean; children: ReactNode }) => <span className={cn('ml-1 rounded-full px-2 py-0.5 text-[11px] font-semibold', bad ? 'bg-bad/15 text-bad' : 'bg-brand/15 text-brand-ink')}>{children}</span>

/* ------------------------------- overview -------------------------------- */

const useStats = () => useAdmin(['stats'], () => rpc<Stats>('admin_stats'))

function Overview() {
  const { data: s, error } = useStats()
  if (error) return <Failed error={error} />
  if (!s) return <Loading />
  const tiles: { k: string; v: string; note: string; warn?: boolean }[] = [
    { k: 'People', v: n(s.users), note: `${n(s.admins)} ${s.admins === 1 ? 'admin' : 'admins'}` },
    { k: 'Active this week', v: n(s.active_7d), note: `${n(s.active_30d)} this month` },
    { k: 'Expenses', v: n(s.expenses), note: `${n(s.expenses_binned)} in trash` },
    { k: 'Total recorded', v: money(s.volume_paise), note: 'across every expense' },
    { k: 'Groups', v: n(s.groups), note: `${n(s.groups_reminding)} with a settle-up day` },
    { k: 'Payments', v: n(s.settlements), note: `${money(s.settled_paise)} settled` },
    { k: 'Failures today', v: n(s.errors_24h), note: `${n(s.errors_total)} on record`, warn: s.errors_24h > 0 },
    { k: 'New accounts', v: !s.signups_enabled ? 'Closed' : s.invite_only ? 'Invite only' : 'Open', note: `${n(s.banned)} blocked` },
    { k: 'Database', v: size(s.db_bytes), note: `${size(s.kept_bytes)} of it logs · ${n(s.audit_rows)} audit rows` },
  ]
  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {tiles.map((t) => (
          <div key={t.k} className={cn('card p-4', t.warn && 'border-bad/40')}>
            <p className="text-xs text-ink-3">{t.k}</p>
            <p className={cn('mt-1 truncate font-display text-xl font-semibold', t.warn && 'text-bad')}>{t.v}</p>
            <p className="mt-0.5 text-xs text-ink-3">{t.note}</p>
          </div>
        ))}
      </div>
      <Days series={s.series ?? []} />
    </>
  )
}

const SERIES = [
  { key: 'expenses', label: 'Expenses', tone: 'bg-brand' },
  { key: 'signups', label: 'Signups', tone: 'bg-good' },
  { key: 'errors', label: 'Failures', tone: 'bg-bad' },
] as const

/** Three small charts, not one: signups beside expenses on a shared scale
 *  would always look like nothing. */
function Days({ series }: { series: NonNullable<Stats['series']> }) {
  const [at, setAt] = useState<number | null>(null)
  if (!series.length) return null
  const i = at ?? series.length - 1
  const day = series[i]
  return (
    <section className="card card-pad">
      <div className="mb-4 flex items-baseline justify-between">
        <h2 className="font-semibold">Last 30 days</h2>
        <span className="text-sm text-ink-3">{new Date(day.day).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</span>
      </div>
      <div className="space-y-4" onPointerLeave={() => setAt(null)}>
        {SERIES.map((s) => {
          const peak = Math.max(1, ...series.map((d) => d[s.key]))
          return (
            <div key={s.key}>
              <p className="mb-1 flex justify-between text-sm">
                <span className="text-ink-2">{s.label}</span>
                <span className="num font-semibold">{n(day[s.key])}</span>
              </p>
              <div className="flex h-12 items-end gap-0.5">
                {series.map((d, j) => (
                  <span key={d.day} className="flex h-full flex-1 items-end" onPointerEnter={() => setAt(j)} onPointerDown={() => setAt(j)}>
                    <span className={cn('w-full rounded-sm transition-opacity', d[s.key] ? s.tone : 'bg-surface-3', at !== null && j !== i && 'opacity-40')} style={{ height: d[s.key] ? `${Math.max(8, (d[s.key] / peak) * 100)}%` : 2 }} />
                  </span>
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

/* -------------------------------- people --------------------------------- */

function People() {
  const [text, setText] = useState('')
  const term = useDeferredValue(text.trim())
  const [open, setOpen] = useState<string | null>(null)
  const { data, error } = useAdmin(['users', term], () => rpc<UserRow[]>('admin_users', { p_search: term || null, p_limit: 100, p_offset: 0 }))
  return (
    <>
      <label className="field flex items-center gap-2">
        <Search className="size-4 text-ink-3" />
        <input className="w-full bg-transparent outline-none focus-visible:outline-none" type="search" placeholder="Search name or email" aria-label="Search people" value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      {error ? (
        <Failed error={error} />
      ) : !data ? (
        <Loading />
      ) : (
        <div className="card divide-y divide-line overflow-hidden">
          {!data.length && <Empty title="Nobody matches" />}
          {data.map((u) => (
            <Item
              key={u.id}
              title={
                <>
                  {u.full_name || u.email}
                  {u.is_admin && <Pill>admin</Pill>}
                  {u.banned && <Pill bad>blocked</Pill>}
                </>
              }
              sub={`${u.email} · ${n(u.expenses)} expenses · ${n(u.groups)} groups · joined ${ago(u.created_at)} · last wrote ${ago(u.last_write)}`}
            >
              <Button size="sm" variant="secondary" onClick={() => setOpen(u.id)}>
                Open
              </Button>
            </Item>
          ))}
        </div>
      )}
      {open && <PersonSheet id={open} onClose={() => setOpen(null)} />}
    </>
  )
}

function Fold({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <details className="rounded-2xl border border-line" open={count > 0 && count <= 6}>
      <summary className="cursor-pointer px-4 py-3 text-sm font-semibold">
        {title} <span className="font-normal text-ink-3">{count ? n(count) : 'none'}</span>
      </summary>
      {count > 0 && <div className="divide-y divide-line border-t border-line">{children}</div>}
    </details>
  )
}

interface LinkOut {
  title: string
  text: string
  action: string
  email: string
  link: string
}

function PersonSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const { data: d, error } = useAdmin(['user', id], () => rpc<UserDetail>('admin_user_detail', { p_user: id }))
  const act = useAct()
  const [renaming, setRenaming] = useState<string | null>(null)
  const [reason, setReason] = useState<string | null>(null)
  const [link, setLink] = useState<LinkOut | null>(null)
  const p = d?.profile
  const email = p?.email ?? ''

  const ask = async (title: string, message: string, confirmLabel: string, work: () => Promise<unknown>, said: string, danger = true) => {
    if (!(await confirmDialog({ title, message, confirmLabel, danger }))) return false
    return act(work, said)
  }
  const makeLink = async (action: 'reset-password' | 'act-as', title: string, text: string) => {
    try {
      const r = await callFunction<{ link?: string; message?: string }>('admin', { action, email })
      if (r.link) setLink({ title, text, action, email, link: r.link })
      else toast(r.message || 'Done')
    } catch (err) {
      toast(errorMessage(err), 'error')
    }
  }

  return (
    <Sheet open onClose={onClose} title={p?.full_name || email || 'Person'} subtitle={p && `${email} · joined ${ago(p.created_at)}`} size="lg">
      {error ? (
        <Failed error={error} />
      ) : !d || !p ? (
        <Loading />
      ) : (
        <div className="space-y-3">
          {!!d.errors?.length && (
            <p className="rounded-2xl border border-warn/30 bg-warn/10 px-4 py-3 text-sm">
              {n(d.errors.length)} {d.errors.length === 1 ? 'failure' : 'failures'} reported. Latest: {d.errors[0].message}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => setRenaming(p.full_name ?? '')}>
              Rename
            </Button>
            <Button size="sm" variant="secondary" onClick={() => makeLink('reset-password', 'Password reset link', 'Single use, and it expires. Opening it sets a new password on that account.')}>
              Reset password
            </Button>
            <Button size="sm" variant="secondary" onClick={() => act(() => callFunction('admin', { action: 'sign-out-everywhere', email }), 'Sessions ended')}>
              Sign out everywhere
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={async () => {
                const ok = await confirmDialog({
                  title: `Act as ${email}?`,
                  message: 'This makes a link that signs this browser in as them, replacing your own session. Anything you do will look like they did it. It is recorded in the audit trail either way.',
                  confirmLabel: 'Make the link',
                  danger: true,
                })
                if (ok) await makeLink('act-as', `Sign in as ${email}`, 'Single use. Opening it makes this browser them.')
              }}
            >
              Act as them
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                p.is_admin
                  ? ask(`Remove admin from ${email}?`, 'They lose this console immediately.', 'Remove admin', () => rpc('admin_set_profile', { p_user: id, p_is_admin: false }), 'Admin removed')
                  : ask(`Make ${email} an admin?`, 'They will be able to read and change everybody’s data, block accounts, and act as any user. Everything they do is recorded.', 'Make admin', () => rpc('admin_set_profile', { p_user: id, p_is_admin: true }), 'They are an admin now', false)
              }
            >
              {p.is_admin ? 'Remove admin' : 'Make admin'}
            </Button>
            <Button size="sm" variant="danger" onClick={() => setReason('')}>
              Block
            </Button>
            <Button
              size="sm"
              variant="danger"
              onClick={async () => {
                const gone = await ask(
                  `Delete ${email}?`,
                  'Everything of theirs goes: expenses, groups they created, splits and payments. This changes other people’s balances, and there is no undo. Blocking them instead keeps every figure intact.',
                  'Delete permanently',
                  () => callFunction('admin', { action: 'delete-user', email }),
                  'Deleted',
                )
                if (gone) onClose()
              }}
            >
              Delete account
            </Button>
          </div>

          <Fold title="Groups" count={d.groups?.length ?? 0}>
            {d.groups?.map((g) => (
              <Item key={g.id} title={`${g.emoji} ${g.name}`} sub={`${n(g.members)} members`}>
                <Button size="sm" variant="danger" onClick={() => ask(`Delete ${g.name}?`, 'Every expense in it goes too, for everybody in it. This cannot be undone.', 'Delete the group', () => rpc('admin_delete_group', { p_group: g.id }), 'Group deleted')}>
                  Delete
                </Button>
              </Item>
            ))}
          </Fold>
          <Fold title="Friends" count={d.friends?.length ?? 0}>
            {d.friends?.map((f) => (
              <Item key={f.email} title={f.name || f.email} sub={f.email} />
            ))}
          </Fold>
          <Fold title="Expenses" count={d.expenses?.length ?? 0}>
            {d.expenses?.slice(0, 200).map((e) => (
              <Item
                key={e.id}
                title={
                  <>
                    {e.emoji || '🧾'} {e.description}
                    {e.deleted_at && <Pill>in trash</Pill>}
                  </>
                }
                sub={`${money(toPaise(e.amount))} · their share ${money(toPaise(e.share))} · ${e.date}`}
              >
                <Button size="sm" variant={e.deleted_at ? 'secondary' : 'danger'} onClick={() => act(() => rpc('admin_set_expense_deleted', { p_expense: e.id, p_deleted: !e.deleted_at }), e.deleted_at ? 'Restored' : 'Moved to trash')}>
                  {e.deleted_at ? 'Restore' : 'Trash'}
                </Button>
              </Item>
            ))}
            {(d.expenses?.length ?? 0) > 200 && <Item title={`And ${n(d.expenses!.length - 200)} older, not listed`} />}
          </Fold>
          <Fold title="Payments" count={d.settlements?.length ?? 0}>
            {d.settlements?.map((s, i) => (
              <Item key={i} title={`${s.from_user === p.id ? 'Paid' : 'Received'} ${money(toPaise(s.amount))}`} sub={[s.on, s.note].filter(Boolean).join(' · ')} />
            ))}
          </Fold>
        </div>
      )}

      {renaming !== null && (
        <Sheet open onClose={() => setRenaming(null)} title="Rename" size="sm">
          <Field label="Name">
            <input className="field" maxLength={60} data-autofocus value={renaming} onChange={(e) => setRenaming(e.target.value)} />
          </Field>
          <Button className="mt-4 w-full" onClick={async () => (await act(() => rpc('admin_set_profile', { p_user: id, p_full_name: renaming }), 'Renamed')) && setRenaming(null)}>
            Save
          </Button>
        </Sheet>
      )}
      {reason !== null && (
        <Sheet open onClose={() => setReason(null)} title={`Block ${email}?`} size="sm" subtitle="They are signed out everywhere, cannot sign in, and cannot sign up again with this address. Their expenses stay, so nobody else’s balances move.">
          <Field label="Reason" hint="Only admins see it. Optional.">
            <input className="field" data-autofocus value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <Button variant="danger" className="mt-4 w-full" onClick={async () => (await act(() => callFunction('admin', { action: 'ban', email, reason }), 'Blocked')) && setReason(null)}>
            Block them
          </Button>
        </Sheet>
      )}
      {link && <LinkSheet {...link} onClose={() => setLink(null)} />}
    </Sheet>
  )
}

function LinkSheet({ title, text, action, email, link, onClose }: LinkOut & { onClose: () => void }) {
  const [busy, setBusy] = useState(false)
  const mail = async () => {
    setBusy(true)
    try {
      // Made afresh rather than resent: the one on screen is single use.
      const r = await callFunction<{ emailed?: boolean; emailedTo?: string; emailError?: string }>('admin', { action, email, deliver: 'email' })
      if (r.emailed) toast(`Sent to ${r.emailedTo}`)
      else toast(r.emailError || 'Could not send it', 'error')
    } catch (err) {
      toast(errorMessage(err), 'error')
    }
    setBusy(false)
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link)
      toast('Link copied')
    } catch {
      toast('Could not copy it. Select the link instead', 'error')
    }
  }
  return (
    <Sheet open onClose={onClose} title={title} subtitle={text} size="sm">
      <code className="block max-h-40 overflow-y-auto rounded-2xl bg-surface-2 p-3 text-xs break-all select-all">{link}</code>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <Button variant="secondary" icon={<Copy className="size-4" />} onClick={copy}>
          Copy
        </Button>
        <Button variant="secondary" icon={<Mail className="size-4" />} loading={busy} onClick={mail}>
          Email it to me
        </Button>
      </div>
      <Button variant="danger" className="mt-2 w-full" onClick={() => window.location.assign(link)}>
        Open it now
      </Button>
    </Sheet>
  )
}

/* -------------------------------- access --------------------------------- */

function Access() {
  const { data: s, error } = useStats()
  const { data: lists } = useAdmin(['lists'], () => rpc<Lists>('admin_lists'))
  const act = useAct()
  if (error) return <Failed error={error} />
  if (!s) return <Loading />
  const setting = (key: string, on: boolean, said: string) => act(() => rpc('admin_set_setting', { p_key: key, p_enabled: on }), said)
  return (
    <>
      <SettingsSection title="Who can create an account">
        <SettingRow title="New accounts" description={s.signups_enabled ? 'Anyone can sign up' : 'Closed: nobody new can register'}>
          <Switch label="New accounts" checked={s.signups_enabled} onChange={(on) => setting('signups_enabled', on, on ? 'Signups open' : 'Signups closed')} />
        </SettingRow>
        <SettingRow title="Invite only" description={s.invite_only ? `Only the ${n(s.allowed_emails)} addresses below` : 'Off: any address may register'}>
          <Switch label="Invite only" checked={s.invite_only} onChange={(on) => setting('invite_only', on, on ? 'Invite only' : 'Open to anyone')} />
        </SettingRow>
      </SettingsSection>

      <CreateForm />

      <SettingsSection title="Blocked addresses" description="Stops a new signup, ends every session, and stops them signing in.">
        <EmailForm label="Block" placeholder="block@this.com" danger withReason onSubmit={(email, reason) => act(() => callFunction('admin', { action: 'ban', email, reason }), 'Blocked')} />
        <div className="-mx-4 mt-3 divide-y divide-line sm:-mx-5">
          {!lists?.banned?.length && <Item title={<span className="text-ink-3">Nobody is blocked.</span>} />}
          {lists?.banned?.map((b) => (
            <Item key={b.email} title={b.email} sub={`${b.reason || 'no reason given'} · ${ago(b.at)}${b.by ? ` by ${b.by}` : ''} · ${b.has_account ? 'has an account' : 'never signed up'}`}>
              <Button size="sm" variant="secondary" onClick={() => act(() => callFunction('admin', { action: 'unban', email: b.email }), 'Unblocked')}>
                Unblock
              </Button>
            </Item>
          ))}
        </div>
      </SettingsSection>

      <SettingsSection title="Allowed while invite only">
        <EmailForm label="Allow" placeholder="allow@this.com" onSubmit={(email) => act(() => rpc('admin_allow_email', { p_email: email, p_note: null }), 'Allowed')} />
        <div className="-mx-4 mt-3 divide-y divide-line sm:-mx-5">
          {!lists?.allowed?.length && <Item title={<span className="text-ink-3">None yet. While invite only is on, nobody can register.</span>} />}
          {lists?.allowed?.map((a) => (
            <Item key={a.email} title={a.email} sub={`${a.note || 'allowed'} · ${ago(a.at)} · ${a.signed_up ? 'signed up' : 'not yet'}`}>
              <Button size="sm" variant="secondary" onClick={() => act(() => rpc('admin_disallow_email', { p_email: a.email }), 'Removed')}>
                Remove
              </Button>
            </Item>
          ))}
        </div>
      </SettingsSection>

      <Schedule s={s} />
    </>
  )
}

function EmailForm({ label, placeholder, danger, withReason, onSubmit }: { label: string; placeholder: string; danger?: boolean; withReason?: boolean; onSubmit: (email: string, reason: string) => Promise<boolean> }) {
  const [email, setEmail] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="flex flex-col gap-2 sm:flex-row"
      onSubmit={async (e) => {
        e.preventDefault()
        const clean = email.trim().toLowerCase()
        if (!clean) return toast('Which address?', 'error')
        setBusy(true)
        if (await onSubmit(clean, reason)) {
          setEmail('')
          setReason('')
        }
        setBusy(false)
      }}
    >
      <input className="field" type="email" autoCapitalize="off" spellCheck={false} placeholder={placeholder} aria-label={`Email to ${label.toLowerCase()}`} value={email} onChange={(e) => setEmail(e.target.value)} />
      {withReason && <input className="field" placeholder="Reason (optional)" aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />}
      <Button type="submit" variant={danger ? 'danger' : 'primary'} loading={busy}>
        {label}
      </Button>
    </form>
  )
}

function CreateForm() {
  const act = useAct()
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const run = async (action: 'create-user' | 'invite-user') => {
    setBusy(action)
    const clean = email.trim().toLowerCase()
    const ok = await act(() => callFunction('admin', action === 'create-user' ? { action, email: clean, password, full_name: name } : { action, email: clean }), action === 'create-user' ? 'Created' : 'Invited')
    if (ok) {
      setEmail('')
      setName('')
      setPassword('')
    }
    setBusy(null)
  }
  return (
    <SettingsSection title="Create or invite" description="Creating lets them sign in at once. An invite relies on Supabase’s own mail, which is throttled hard.">
      <div className="grid gap-2 sm:grid-cols-3">
        <input className="field" type="email" autoCapitalize="off" spellCheck={false} placeholder="their@email.com" aria-label="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <input className="field" placeholder="Name (optional)" aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
        <input className="field" type="password" autoComplete="new-password" placeholder="Password (8 or more)" aria-label="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button loading={busy === 'create-user'} onClick={() => run('create-user')}>
          Create account
        </Button>
        <Button variant="secondary" loading={busy === 'invite-user'} onClick={() => run('invite-user')}>
          Email an invite instead
        </Button>
      </div>
    </SettingsSection>
  )
}

function Schedule({ s }: { s: Stats }) {
  const act = useAct()
  const [tz, setTz] = useState(s.timezone ?? '')
  const job = (title: string, on: boolean, yes: string, no: string) => (
    <SettingRow title={title} description={on ? yes : no}>
      <Pill bad={!on}>{on ? 'on' : 'off'}</Pill>
    </SettingRow>
  )
  return (
    <SettingsSection title="Schedule" description={`It is ${s.local_now} in ${s.timezone}. Midnight there is when things happen.`}>
      {job('Settle-up reminders', s.reminders_scheduled, 'Checked hourly', 'Not scheduled. Re-apply schema.sql, and see README 4.8.')}
      {job('Repeating expenses', s.recurring_scheduled, 'Checked every five minutes', 'Not scheduled. They only post when their owner opens the app.')}
      <form
        className="mt-3 flex gap-2 border-t border-line pt-3.5"
        onSubmit={(e) => {
          e.preventDefault()
          void act(() => rpc('admin_set_timezone', { p_tz: tz.trim() }), 'Timezone set')
        }}
      >
        <input className="field" autoCapitalize="off" spellCheck={false} placeholder="Asia/Kolkata" aria-label="Timezone" value={tz} onChange={(e) => setTz(e.target.value)} />
        <Button type="submit" variant="secondary">
          Set
        </Button>
      </form>
    </SettingsSection>
  )
}

/* --------------------------- failures and trail -------------------------- */

interface Grouped {
  message: string
  n: number
  people: number
  last_at: string
  source: string | null
  stack: string | null
}

function Failures() {
  const { data, error } = useAdmin(['errors'], () => rpc<{ grouped: Grouped[] | null }>('admin_errors', { p_limit: 200 }))
  const act = useAct()
  if (error) return <Failed error={error} />
  if (!data) return <Loading />
  const rows = data.grouped ?? []
  return (
    <>
      <div className="flex items-center justify-between gap-3 px-1">
        <p className="text-sm text-ink-3">What the app threw on people’s devices, grouped.</p>
        {rows.length > 0 && (
          <Button
            size="sm"
            variant="danger"
            onClick={async () => {
              const ok = await confirmDialog({ title: 'Clear every failure report?', message: 'They are only diagnostics, but you will not be able to tell a fixed bug from one that has not been reported again yet.', confirmLabel: 'Clear them', danger: true })
              if (ok) await act(() => rpc('admin_clear_errors'), 'Cleared')
            }}
          >
            Clear all
          </Button>
        )}
      </div>
      <div className="card divide-y divide-line overflow-hidden">
        {!rows.length && <Empty title="Nothing has thrown">Reports arrive here on their own.</Empty>}
        {rows.map((g) => (
          <details key={g.message} className="px-4 py-3">
            <summary className="cursor-pointer text-sm">
              <span className="font-medium break-words">{g.message}</span>
              <span className="block text-xs text-ink-3">
                {n(g.n)}× · {n(g.people)} {g.people === 1 ? 'person' : 'people'} · last {ago(g.last_at)}
                {g.source && ` · ${g.source}`}
              </span>
            </summary>
            <pre className="mt-2 overflow-x-auto rounded-xl bg-surface-2 p-3 text-xs">{g.stack || 'No stack recorded'}</pre>
          </details>
        ))}
      </div>
    </>
  )
}

function Trail() {
  const { data, error } = useAdmin(['trail'], () => rpc<{ action: string; target_email: string | null; actor_email: string | null; at: string; detail: Record<string, unknown> | null }[]>('admin_audit_log', { p_limit: 300 }))
  if (error) return <Failed error={error} />
  if (!data) return <Loading />
  return (
    <>
      <p className="px-1 text-sm text-ink-3">Every administrative action. Nobody can change or delete this, including you.</p>
      <div className="card divide-y divide-line overflow-hidden">
        {!data.length && <Empty title="Nothing yet" />}
        {data.map((a, i) => (
          <Item key={i} title={`${a.action.replace(/_/g, ' ')}${a.target_email ? `: ${a.target_email}` : ''}`} sub={`${a.actor_email || 'someone'} · ${ago(a.at)}${a.detail && Object.keys(a.detail).length ? ` · ${JSON.stringify(a.detail)}` : ''}`} />
        ))}
      </div>
    </>
  )
}
