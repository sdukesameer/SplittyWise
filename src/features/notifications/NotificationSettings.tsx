import { useEffect, useState } from 'react'
import { callFunction } from '@/lib/api'
import { useAppData } from '@/lib/app-data'
import { useAuth } from '@/lib/auth'
import { disablePush, enablePush, pushStatus, type PushStatus } from '@/lib/push'
import { toast } from '@/lib/toast'
import { notifyAllows } from '@/domain/people'
import type { EmailCadence } from '@/domain/types'
import { SettingRow, SettingsSection } from '@/components/Section'
import { Button, OptionList, Sheet, Switch } from '@/components/ui'

const PUSH_TEXT: Record<PushStatus | 'checking', string> = {
  checking: 'Checking this device…',
  on: 'On for this device. One for each thing that happens.',
  off: 'A notification on this device when something involves you.',
  denied: 'Blocked. Allow notifications for this site in your browser or phone settings.',
  'ios-install': 'On iPhone, add the app to your Home Screen first, then open it from there.',
  unsupported: 'This browser cannot show notifications.',
}

const CADENCES: { value: EmailCadence; label: string; hint: string }[] = [
  { value: 'off', label: 'No emails', hint: 'The bell and phone notifications still work' },
  { value: 'daily', label: 'Daily digest', hint: 'One email with the day’s activity, and none on a quiet day' },
  { value: 'weekly', label: 'Weekly summary', hint: 'Sundays: the week, and who owes whom' },
  { value: 'monthly', label: 'Monthly reminder', hint: 'The 1st: the month, and what is still open' },
  { value: 'instant', label: 'As it happens', hint: 'At most one every fifteen minutes' },
]

const KINDS: { title: string; rows: [key: string, label: string][] }[] = [
  {
    title: 'Expenses',
    rows: [
      ['expense_added', 'Added'],
      ['added_to_expense', 'You are added to one'],
      ['expense_updated', 'Changed'],
      ['expense_deleted', 'Deleted'],
      ['expense_restored', 'Restored'],
      ['comment', 'Comments'],
      ['recurring_posted', 'A repeating one is added'],
      ['recurring_failed', 'A repeating one could not be added'],
      ['bill_waiting', 'A bill is waiting for its amount'],
      ['bill_skipped', 'A bill is skipped'],
    ],
  },
  {
    title: 'Settling up',
    rows: [
      ['settlement', 'Payments recorded'],
      ['settlement_confirmed', 'Your payment is confirmed'],
      ['settlement_declined', 'Your payment did not arrive'],
      ['settlement_undone', 'Payments undone'],
      ['nudge', 'Reminders from friends'],
      ['settle_reminder', 'A group’s settle-up day'],
    ],
  },
  {
    title: 'Summaries',
    rows: [
      ['weekly_summary', 'Weekly, on Sunday (phone)'],
      ['month_summary', 'When a month ends'],
    ],
  },
  {
    title: 'People',
    rows: [
      ['friend_added', 'New friends'],
      ['group_added', 'Added to a group'],
      ['own_actions', 'A record of what you do yourself'],
    ],
  },
]

const hourLabel = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString('en-IN', { hour: 'numeric' })

export function NotificationSettings() {
  const { refresh } = useAppData()
  const { user, profile, isAdmin, saveProfile } = useAuth()
  const [push, setPush] = useState<PushStatus | 'checking'>('checking')
  const [busy, setBusy] = useState<'push' | 'push-test' | 'email-test' | null>(null)
  const [choosing, setChoosing] = useState(false)

  useEffect(() => {
    void pushStatus().then(setPush)
  }, [])

  const cadence: EmailCadence = profile?.email_cadence ?? 'off'
  const hour = profile?.email_hour ?? 8

  const save = async (patch: Parameters<typeof saveProfile>[0], said?: string) => {
    const problem = await saveProfile(patch)
    if (problem) toast(problem, 'error')
    else if (said) toast(said)
  }
  const togglePush = async (on: boolean) => {
    setBusy('push')
    try {
      await (on ? enablePush() : disablePush())
      toast(on ? 'Notifications on for this device' : 'Notifications off for this device')
    } catch (err) {
      toast((err as Error).message, 'error')
    }
    setPush(await pushStatus())
    setBusy(null)
  }
  const test = async (kind: 'push-test' | 'email-test') => {
    setBusy(kind)
    try {
      const r = await callFunction<{ sent?: number; sentTo?: string }>(kind)
      toast(kind === 'push-test' ? `Sent to ${r.sent} ${r.sent === 1 ? 'device' : 'devices'}` : `Sent to ${r.sentTo}. Check spam too`)
    } catch (err) {
      toast((err as Error).message, 'error')
    }
    setBusy(null)
  }
  const mute = async (key: string, on: boolean) => {
    await save({ notify_prefs: { ...profile?.notify_prefs, [key]: on } })
    void refresh()
  }

  const kinds = isAdmin ? [...KINDS, { title: 'Admin', rows: [['account_created', 'Somebody signs up']] as [string, string][] }] : KINDS

  return (
    <SettingsSection id="notifications" title="Notifications">
      <SettingRow title="On this device" description={PUSH_TEXT[push]}>
        <Switch label="Notifications on this device" checked={push === 'on'} disabled={!!busy || push === 'checking' || push === 'unsupported' || push === 'ios-install'} onChange={togglePush} />
      </SettingRow>
      {push === 'on' && (
        <SettingRow title="Try it">
          <Button size="sm" variant="secondary" loading={busy === 'push-test'} onClick={() => test('push-test')}>
            Send a test
          </Button>
        </SettingRow>
      )}

      <div className="border-t border-line py-3.5">
        <p className="font-medium">Email</p>
        <p className="mt-0.5 mb-3 text-sm text-ink-3">To {user?.email}. Batched, so your inbox stays quiet.</p>
        <OptionList value={cadence} options={CADENCES} onPick={(v) => save({ email_cadence: v }, v === 'off' ? 'Emails off' : 'Email preference saved')} />
        {cadence !== 'off' && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {cadence !== 'instant' && (
              <label className="chip">
                Around
                <select className="bg-transparent font-medium text-ink outline-none" value={hour} onChange={(e) => save({ email_hour: Number(e.target.value) }, 'Time saved')}>
                  {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={h} className="bg-surface text-ink">
                      {hourLabel(h)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <Button size="sm" variant="secondary" loading={busy === 'email-test'} onClick={() => test('email-test')}>
              Send a test
            </Button>
          </div>
        )}
      </div>

      <SettingRow title="What reaches you" description="Turn off the kinds you do not want, everywhere at once.">
        <Button size="sm" variant="secondary" onClick={() => setChoosing(true)}>
          Choose
        </Button>
      </SettingRow>

      <Sheet open={choosing} onClose={() => setChoosing(false)} title="What reaches you" size="sm" subtitle="Applies to the bell, your phone and email.">
        <div className="space-y-5">
          {kinds.map((g) => (
            <section key={g.title}>
              <h3 className="label">{g.title}</h3>
              <div className="divide-y divide-line rounded-lg border border-line px-4">
                {g.rows.map(([key, label]) => (
                  <div key={key} className="flex items-center justify-between gap-3 py-2.5">
                    <span className="text-sm font-medium">{label}</span>
                    <Switch label={label} checked={notifyAllows(profile, key)} onChange={(on) => mute(key, on)} />
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </Sheet>
    </SettingsSection>
  )
}
