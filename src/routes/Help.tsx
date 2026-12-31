import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Check, ChevronRight, CircleHelp, X } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { cn } from '@/lib/cn'
import { supabase } from '@/lib/supabase'
import { openAdd, openSearch } from '@/lib/ui-store'
import { BackBar } from '@/components/BackBar'
import { SettingsSection } from '@/components/Section'
import { Spinner } from '@/components/ui'

/** A path to go to, or something to open. */
type Go = string | (() => void)

const FIRST: [title: string, text: string, go: Go][] = [
  ['Add a friend', 'By email if they have an account, or with a link that signs them up and connects you.', '/'],
  ['Make a group for the flat or the trip', 'Everybody in it sees its expenses and balances.', '/groups'],
  ['Add an expense', 'What it was for, then how much. Sums like 240+80*2 work.', () => openAdd()],
  ['Turn on notifications', 'On iPhone, add the app to your Home Screen first.', '/settings/notifications'],
  ['Set up anything monthly', 'Choose Repeats when adding rent or wifi, and it adds itself on the day.', '/recurring'],
]

const TOPICS: [title: string, text: string, go?: Go][] = [
  ['Splitting', 'Equally (untick anybody not in), exact amounts, percentages, shares, or equal with adjustments. More than one person can have paid. Save a split you use often, and give each group its own usual one.', () => openAdd()],
  ['Typing less', 'The description suggests what you have called things before and fills in the rest. Anything entered twice becomes a one-tap button above the form. The microphone lets you say it.', () => openAdd()],
  ['Entered twice?', 'The same amount on the same day with the same people asks "Already added?" first.'],
  ['Receipts', 'Read an order screenshot into lines, tick who had what, and fees are shared by order size. Pasting the order text is exact and uploads nothing.', () => openAdd({ scan: true })],
  ['Bills that change', 'Electricity on the 2nd? A blank bill appears that day, and the people you choose are reminded every morning until one of them adds the amount or skips it.', '/recurring'],
  ['Repeating expenses', 'Added just after midnight on the day, with a notification. A month in the name moves with it: "Rent November" becomes "Rent December".', '/recurring'],
  ['Settling up', 'Opens your UPI app with the amount filled in. Part payments are fine. Add your own UPI ID in Account so others can pay you.', '/account'],
  ['Emails, without the noise', 'Choose one a day, one a week, or one a month instead of one for every expense.', '/settings/notifications'],
  ['Categories and budgets', 'Your own categories, each with an optional monthly cap.', '/categories'],
  ['Charts and export', 'Where it goes by category and month, and a CSV of everything.', '/insights'],
  ['Search', 'Every expense, by description, person, group or amount.', openSearch],
  ['Deleted something?', 'Trash keeps it for thirty days.', '/trash'],
  ['No signal', 'An expense added offline is kept on the device and sent when you are back.'],
]

const KEYS: [string, string][] = [
  ['N', 'Add an expense'],
  ['/ or Ctrl K', 'Search'],
  ['G then H, G, A, I, S', 'Home, Groups, Activity, Insights, Account'],
  ['?', 'This page'],
]

export default function Help() {
  const { isAdmin } = useAuth()
  const navigate = useNavigate()
  const run = (go: Go) => (typeof go === 'string' ? navigate(go) : go())

  const row = (title: string, text: string, go?: Go, mark?: number) => {
    const body = (
      <>
        {mark && <span className="grid size-8 shrink-0 place-items-center rounded-md bg-surface-2 text-sm text-ink-2">{mark}</span>}
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{title}</span>
          <span className="block text-sm text-ink-3">{text}</span>
        </span>
        {go && <ChevronRight className="size-4 shrink-0 text-ink-3" />}
      </>
    )
    const cls = 'flex w-full items-center gap-3 px-4 py-3 text-left'
    return go ? (
      <button key={title} type="button" className={cn(cls, 'transition-colors hover:bg-surface-2')} onClick={() => run(go)}>
        {body}
      </button>
    ) : (
      <div key={title} className={cls}>
        {body}
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <BackBar to="/account" label="Account" />
      <section>
        <h2 className="mb-2 px-1 font-medium">Your first five minutes</h2>
        <div className="card divide-y divide-line overflow-hidden">{FIRST.map(([t, x, go], i) => row(t, x, go, i + 1))}</div>
      </section>
      <section>
        <h2 className="mb-2 px-1 font-medium">How things work</h2>
        <div className="card divide-y divide-line overflow-hidden">{TOPICS.map(([t, x, go]) => row(t, x, go))}</div>
      </section>
      <section className="hidden md:block">
        <h2 className="mb-2 px-1 font-medium">Keyboard</h2>
        <div className="card divide-y divide-line px-4 text-sm">
          {KEYS.map(([k, what]) => (
            <div key={k} className="flex justify-between py-2.5">
              <span className="text-ink-2">{what}</span>
              <kbd className="font-sans font-medium">{k}</kbd>
            </div>
          ))}
        </div>
      </section>
      {isAdmin && <SiteSetup />}
    </div>
  )
}

/* ----------------------------- site setup -------------------------------- */

interface CheckRow {
  name: string
  /** Null is "could not ask", which is not the same as no. */
  ok: boolean | null
  detail: string
  fix?: string
}

const getJson = async <T,>(url: string): Promise<T | null> => {
  try {
    const res = await fetch(url)
    return res.ok ? ((await res.json()) as T) : null
  } catch {
    return null
  }
}

async function siteChecks(): Promise<CheckRow[]> {
  const [{ data: stats }, scan, push] = await Promise.all([
    supabase.rpc('admin_stats'),
    getJson<{ ready?: boolean; providers?: string[] }>('/.netlify/functions/scan'),
    getJson<{ publicKey?: string }>('/.netlify/functions/notify-push'),
  ])
  const cron = 'Turn on pg_cron in Supabase, then run ./scripts/db apply (README 4.8).'
  const rows: CheckRow[] = stats
    ? [
        { name: 'New accounts', ok: true, detail: stats.signups_enabled === false ? 'Closed: nobody new can sign up' : stats.invite_only ? 'Invite only' : 'Open to anyone' },
        { name: 'Settle-up reminders', ok: !!stats.reminders_scheduled, detail: stats.reminders_scheduled ? 'Scheduled, hourly' : 'Not scheduled', fix: cron },
        { name: 'Repeating expenses', ok: !!stats.recurring_scheduled, detail: stats.recurring_scheduled ? `Every five minutes, posting at midnight ${stats.timezone ?? ''}` : 'Not scheduled, so they wait for somebody to open the app', fix: cron },
      ]
    : [{ name: 'Database', ok: null, detail: 'admin_stats() did not answer', fix: 'Run ./scripts/db apply. The database may be older than the app.' }]
  rows.push(
    scan
      ? { name: 'Receipt reading', ok: !!scan.ready, detail: scan.providers?.join(', ') || 'No reader configured', fix: 'Set GEMINI_API_KEY (free) or OCR_SPACE_API_KEY in Netlify, then redeploy (README 4.9).' }
      : { name: 'Receipt reading', ok: null, detail: 'The scan function did not answer', fix: 'It runs on Netlify or under npm run dev.' },
    push?.publicKey
      ? { name: 'Phone notifications', ok: true, detail: 'Keys set' }
      : { name: 'Phone notifications', ok: push ? false : null, detail: push ? 'No VAPID keys' : 'The push function did not answer', fix: 'Run node scripts/vapid-keys.mjs, then set the keys in Netlify (README 4.11).' },
  )
  return rows
}

function SiteSetup() {
  const { data } = useQuery({ queryKey: ['site-setup'], queryFn: siteChecks, staleTime: 0 })
  return (
    <SettingsSection title="Site setup" description="This deploy, checked just now. Only admins see this.">
      {!data && <Spinner />}
      <div className="space-y-3.5">
        {data?.map((c) => {
          const Icon = c.ok ? Check : c.ok === false ? X : CircleHelp
          return (
            <div key={c.name} className="flex gap-3">
              <Icon className={cn('mt-0.5 size-5 shrink-0', c.ok ? 'text-good' : c.ok === false ? 'text-bad' : 'text-ink-3')} aria-label={c.ok ? 'Working' : c.ok === false ? 'Needs fixing' : 'Unknown'} />
              <div className="min-w-0 text-sm">
                <p className="font-medium">{c.name}</p>
                <p className="text-ink-3">{c.detail}</p>
                {!c.ok && c.fix && <p className="mt-0.5 text-ink-2">{c.fix}</p>}
              </div>
            </div>
          )
        })}
      </div>
    </SettingsSection>
  )
}
