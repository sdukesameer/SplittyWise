import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { BarChart3, Camera, ChevronRight, Download, HelpCircle, LogOut, Repeat, Shield, Smartphone, Tag, Trash2 } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { useAuth } from '@/lib/auth'
import { isEmail } from '@/lib/auth-errors'
import { cn } from '@/lib/cn'
import { APP_VERSION } from '@/lib/config'
import { prepareImage, readableSize } from '@/lib/image'
import { disableLock, enableLock, lockAvailable, lockEnabled } from '@/lib/lock'
import { promptInstall, usePwa } from '@/lib/pwa'
import { downloadCsv } from '@/lib/share'
import { supabase } from '@/lib/supabase'
import { usePrivacy, useTheme } from '@/lib/theme'
import { toast } from '@/lib/toast'
import { formShows } from '@/domain/people'
import { isUpiId } from '@/domain/upi'
import type { Profile } from '@/domain/types'
import { NotificationSettings } from '@/features/notifications/NotificationSettings'
import { Avatar } from '@/components/Avatar'
import { SettingRow, SettingsSection } from '@/components/Section'
import { Button, Field, PickerRow, Segmented, Sheet, Switch } from '@/components/ui'

const LINKS = [
  { to: '/insights', label: 'Insights', hint: 'Where your money goes', icon: BarChart3 },
  { to: '/recurring', label: 'Repeating expenses', hint: 'Rent, wifi, anything monthly', icon: Repeat },
  { to: '/categories', label: 'Categories and budgets', hint: 'Cap what you spend each month', icon: Tag },
  { to: '/trash', label: 'Trash', hint: 'Deleted things, kept thirty days', icon: Trash2 },
  { to: '/help', label: 'Help', hint: 'What everything does', icon: HelpCircle },
]

const FORM_ROWS = [
  { key: 'category', label: 'Category' },
  { key: 'repeat', label: 'Repeats' },
  { key: 'scan', label: 'Receipt' },
  { key: 'note', label: 'Note' },
]

type Editing = 'name' | 'upi' | 'email' | 'password' | 'avatar' | null

export default function Account() {
  const { L } = useAppData()
  const { user, profile, isAdmin, saveProfile, signOut } = useAuth()
  const { pathname } = useLocation()
  const [editing, setEditing] = useState<Editing>(null)
  const [theme, setTheme] = useTheme()
  const [privacy, setPrivacy] = usePrivacy()
  const [leaving, setLeaving] = useState(false)
  const close = () => setEditing(null)

  // The links in our emails open straight on the notification settings.
  const wantsNotifications = pathname === '/settings/notifications'
  useEffect(() => {
    if (wantsNotifications) document.getElementById('notifications')?.scrollIntoView({ block: 'start' })
  }, [wantsNotifications])

  const showRow = async (key: string, on: boolean) => {
    const problem = await saveProfile({ ui_prefs: { ...profile?.ui_prefs, [`hide_${key}`]: !on } })
    if (problem) toast(problem, 'error')
  }

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <section className="card card-pad flex animate-rise items-center gap-4">
        <button type="button" aria-label="Change your picture" className="relative shrink-0 rounded-full" onClick={() => setEditing('avatar')}>
          <Avatar id={user!.id} size="lg" />
          <span className="absolute -right-1 -bottom-1 grid size-7 place-items-center rounded-full border-2 border-surface bg-brand text-white">
            <Camera className="size-3.5" />
          </span>
        </button>
        <div className="min-w-0">
          <h2 className="truncate text-xl font-semibold">{profile?.full_name || 'You'}</h2>
          <p className="truncate text-sm text-ink-3">{profile?.email ?? user?.email}</p>
        </div>
      </section>

      <nav className="card divide-y divide-line overflow-hidden" aria-label="More">
        {[...LINKS, ...(isAdmin ? [{ to: '/admin', label: 'Admin console', hint: 'People, access and failures', icon: Shield }] : [])].map(({ to, label, hint, icon: Icon }) => (
          <Link key={to} to={to} className="flex items-center gap-3 px-4 py-3 transition hover:bg-surface-2">
            <span className="grid size-10 place-items-center rounded-2xl bg-brand/12 text-brand-ink">
              <Icon className="size-[18px]" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{label}</span>
              <span className="block truncate text-xs text-ink-3">{hint}</span>
            </span>
            <ChevronRight className="size-4 text-ink-3" />
          </Link>
        ))}
      </nav>

      <SettingsSection title="You">
        <div className="-mx-4 -mb-4 divide-y divide-line border-t border-line sm:-mx-5 sm:-mb-5">
          <PickerRow label="Name" value={profile?.full_name || 'Add your name'} onClick={() => setEditing('name')} />
          <PickerRow label="UPI ID" value={profile?.upi_id || 'Let friends pay you in one tap'} empty={!profile?.upi_id} onClick={() => setEditing('upi')} />
          <PickerRow label="Email" value={user?.email} onClick={() => setEditing('email')} />
          <PickerRow label="Password" value="Change" empty onClick={() => setEditing('password')} />
        </div>
      </SettingsSection>

      <NotificationSettings />

      <SettingsSection title="Look">
        <SettingRow title="Theme" className="flex-wrap">
          <Segmented
            value={theme}
            onChange={setTheme}
            options={[
              { value: 'system', label: 'Auto' },
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
            ]}
          />
        </SettingRow>
        <SettingRow title="Hide amounts" description="Blurs every figure, for when somebody is looking over your shoulder.">
          <Switch label="Hide amounts" checked={privacy} onChange={setPrivacy} />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="The expense form" description="Turn off the rows you never use.">
        {FORM_ROWS.map((r) => (
          <SettingRow key={r.key} title={r.label}>
            <Switch label={`Show ${r.label}`} checked={formShows(profile, r.key)} onChange={(on) => showRow(r.key, on)} />
          </SettingRow>
        ))}
      </SettingsSection>

      <SettingsSection title="This device">
        <LockRow />
        <InstallRow />
        <SettingRow title="Export everything" description="Every expense and payment, as a CSV for Excel or Sheets. Built on this device.">
          <Button size="sm" variant="secondary" icon={<Download className="size-4" />} onClick={() => downloadCsv(L, {}, 'all')}>
            Export
          </Button>
        </SettingRow>
      </SettingsSection>

      <Button
        variant="danger"
        className="w-full"
        icon={<LogOut className="size-4" />}
        loading={leaving}
        onClick={() => {
          setLeaving(true)
          void signOut()
        }}
      >
        Sign out
      </Button>
      <p className="text-center text-xs text-ink-3">SplittyWise {APP_VERSION}</p>

      {editing === 'name' && <NameSheet onClose={close} />}
      {editing === 'upi' && <UpiSheet onClose={close} />}
      {editing === 'email' && <EmailSheet onClose={close} />}
      {editing === 'password' && <PasswordSheet onClose={close} />}
      {editing === 'avatar' && <AvatarSheet onClose={close} />}
    </div>
  )
}

/* ------------------------------ this device ------------------------------ */

function LockRow() {
  const { user, profile } = useAuth()
  const [on, setOn] = useState(lockEnabled)
  const change = async (want: boolean) => {
    if (!want) {
      disableLock()
      return setOn(false)
    }
    const problem = await enableLock({ id: user!.id, email: user!.email ?? '', name: profile?.full_name ?? '' })
    if (problem) return toast(problem, 'error')
    setOn(true)
    toast('Locked with your face or fingerprint')
  }
  return (
    <SettingRow title="App lock" description={lockAvailable ? 'Face ID or fingerprint every time the app opens. Signing out is always a way past it.' : 'This device or browser cannot do this.'}>
      <Switch label="App lock" checked={on} disabled={!lockAvailable} onChange={change} />
    </SettingRow>
  )
}

function InstallRow() {
  const pwa = usePwa()
  if (pwa.installed) return null
  return (
    <SettingRow title="Install the app" description={pwa.isIOS ? 'In Safari, tap Share, then Add to Home Screen.' : pwa.canInstall ? 'Its own icon and window, and it opens without a connection.' : 'Use your browser’s menu, then Install or Add to Home screen.'}>
      {pwa.canInstall && (
        <Button size="sm" icon={<Smartphone className="size-4" />} onClick={() => void promptInstall()}>
          Install
        </Button>
      )}
    </SettingRow>
  )
}

/* -------------------------------- sheets --------------------------------- */

/** A sheet around one field, with its own error and busy state. */
function OneField({ title, subtitle, confirm, children, submit, onClose, extra }: { title: string; subtitle?: ReactNode; confirm: string; children: (error: string | null) => ReactNode; submit: () => Promise<string | null>; onClose: () => void; extra?: ReactNode }) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const go = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    const problem = await submit()
    setBusy(false)
    if (problem) return setError(problem)
    onClose()
  }
  return (
    <Sheet open onClose={onClose} title={title} subtitle={subtitle} size="sm">
      <form className="space-y-4 pt-1" onSubmit={go} noValidate>
        {children(error)}
        <Button type="submit" className="w-full" loading={busy}>
          {confirm}
        </Button>
        {extra}
      </form>
    </Sheet>
  )
}

function useSave() {
  const { saveProfile } = useAuth()
  return async (patch: Partial<Profile>, said: string) => {
    const problem = await saveProfile(patch)
    if (!problem) toast(said)
    return problem
  }
}

function NameSheet({ onClose }: { onClose: () => void }) {
  const { profile } = useAuth()
  const save = useSave()
  const [name, setName] = useState(profile?.full_name ?? '')
  return (
    <OneField title="Your name" confirm="Save" onClose={onClose} submit={async () => (name.trim() ? save({ full_name: name.trim() }, 'Name updated') : 'Your name cannot be empty.')}>
      {(error) => (
        <Field label="What friends see" error={error}>
          <input className="field" autoComplete="name" maxLength={60} value={name} data-autofocus onChange={(e) => setName(e.target.value)} />
        </Field>
      )}
    </OneField>
  )
}

function UpiSheet({ onClose }: { onClose: () => void }) {
  const { profile } = useAuth()
  const save = useSave()
  const [upi, setUpi] = useState(profile?.upi_id ?? '')
  return (
    <OneField
      title="Your UPI ID"
      subtitle="Friends settling up get a button that opens their payment app with the amount filled in."
      confirm="Save"
      onClose={onClose}
      submit={async () => {
        const clean = upi.trim()
        if (clean && !isUpiId(clean)) return 'That does not look like a UPI ID. Try name@bank.'
        return save({ upi_id: clean || null }, clean ? 'UPI ID saved' : 'UPI ID removed')
      }}
    >
      {(error) => (
        <Field label="UPI ID" error={error} hint="Only people you split with can see it. Leave it empty to remove it.">
          <input className="field" inputMode="email" autoCapitalize="off" autoComplete="off" spellCheck={false} placeholder="yourname@okhdfcbank" value={upi} data-autofocus onChange={(e) => setUpi(e.target.value)} />
        </Field>
      )}
    </OneField>
  )
}

function EmailSheet({ onClose }: { onClose: () => void }) {
  const { user } = useAuth()
  const now = user?.email ?? ''
  const [email, setEmail] = useState(now)
  return (
    <OneField
      title="Your email"
      subtitle="What you sign in with. The change happens once you open the link we send to the new address, so a typo cannot lock you out."
      confirm="Send the confirmation"
      onClose={onClose}
      submit={async () => {
        const clean = email.trim().toLowerCase()
        if (!isEmail(clean)) return 'That does not look like an email address.'
        if (clean === now.toLowerCase()) return 'That is already your address.'
        const { error } = await supabase.auth.updateUser({ email: clean })
        if (error) return /already/i.test(error.message) ? 'Another account already uses that address.' : error.message
        toast('Confirmation sent. Open it to finish')
        return null
      }}
    >
      {(error) => (
        <Field label="Email" error={error} hint="Your friends and groups stay connected.">
          <input className="field" type="email" autoCapitalize="off" autoComplete="email" spellCheck={false} value={email} data-autofocus onChange={(e) => setEmail(e.target.value)} />
        </Field>
      )}
    </OneField>
  )
}

function PasswordSheet({ onClose }: { onClose: () => void }) {
  const { user } = useAuth()
  return (
    <OneField
      title="Change password"
      confirm="Send the link"
      onClose={onClose}
      submit={async () => {
        const { error } = await supabase.auth.resetPasswordForEmail(user!.email!, { redirectTo: `${window.location.origin}/#/reset` })
        if (error) return error.message
        toast('Check your email, and your spam folder')
        return null
      }}
    >
      {(error) => (
        <>
          <p className="text-sm text-ink-2">
            We will email a link to <strong className="text-ink">{user?.email}</strong>. Open it and you can set a new password straight away.
          </p>
          {error && <p className="text-sm text-bad">{error}</p>}
        </>
      )}
    </OneField>
  )
}

const FACES = '🙂 😎 🤓 🥳 😄 🤩 🫠 🐱 🐶 🦊 🐼 🐨 🦁 🐯 🐸 🐧 🦉 🦄 🐙 🦋 🌻 🌵 🍀 🔥 ⭐️ 🌙 ⚡️ 🌈 🍕 🍔 🍜 🍣 ☕️ 🍩 🥑 🍉 ⚽️ 🏀 🎸 🎧 🎮 🚀 ✈️ 🏔 🏖 🎯 💎 👑 🧿 🪄'.split(' ')

function AvatarSheet({ onClose }: { onClose: () => void }) {
  const { user, profile } = useAuth()
  const save = useSave()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const old = profile?.avatar_path

  const finish = async (patch: Partial<Profile>, said: string) => {
    const problem = await save(patch, said)
    if (problem) return toast(problem, 'error')
    if (old && 'avatar_path' in patch) void supabase.storage.from('avatars').remove([old])
    onClose()
  }
  const upload = async (file: File) => {
    setBusy(true)
    try {
      const blob = await prepareImage(file, { maxDim: 512, square: true })
      const path = `${user!.id}/${Date.now()}.jpg`
      const up = await supabase.storage.from('avatars').upload(path, blob, { contentType: 'image/jpeg', upsert: false })
      if (up.error) throw up.error
      await finish({ avatar_path: path }, `Photo updated · ${readableSize(blob.size)}`)
    } catch (err) {
      toast((err as Error).message || 'Could not use that picture', 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet open onClose={onClose} title="Your picture" size="sm">
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void upload(file)
        }}
      />
      <div className="mb-5 flex items-center gap-4">
        <Avatar id={user!.id} size="lg" />
        <div className="flex flex-1 flex-col gap-2">
          <Button size="sm" icon={<Camera className="size-4" />} loading={busy} onClick={() => input.current?.click()}>
            {old ? 'Change the photo' : 'Use a photo'}
          </Button>
          {old && (
            <Button size="sm" variant="danger" onClick={() => finish({ avatar_path: null }, 'Photo removed')}>
              Remove it
            </Button>
          )}
        </div>
      </div>
      <h3 className="label">Or pick a face</h3>
      <div className="grid grid-cols-8 gap-1.5">
        {FACES.map((e) => (
          <button
            key={e}
            type="button"
            aria-label={e}
            aria-pressed={!old && profile?.avatar_emoji === e}
            className={cn('grid aspect-square place-items-center rounded-xl text-xl transition hover:bg-surface-3 active:scale-90', !old && profile?.avatar_emoji === e ? 'bg-brand/20 ring-2 ring-brand' : 'bg-surface-2')}
            // A photo would hide the face just picked, so it goes.
            onClick={() => finish(old ? { avatar_emoji: e, avatar_path: null } : { avatar_emoji: e }, 'Picture updated')}
          >
            {e}
          </button>
        ))}
      </div>
    </Sheet>
  )
}
