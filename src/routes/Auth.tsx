import { useEffect, useState, type FormEvent } from 'react'
import { Calculator, HandCoins, Repeat, ScanLine, WifiOff } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/lib/auth'
import { humanize, isEmail, MIN_PASSWORD } from '@/lib/auth-errors'
import { incoming, readPendingInvite } from '@/lib/legacy-links'
import { toast } from '@/lib/toast'
import { Button, Field, Notice } from '@/components/ui'
import { Logo } from '@/components/Logo'

type Mode = 'signin' | 'signup' | 'verify' | 'forgot'

const FEATURES = [
  { icon: HandCoins, title: 'One number per person', text: 'Every shared bill, netted down to who owes whom.' },
  { icon: ScanLine, title: 'Scan the bill', text: 'Photograph a receipt and tap who had what.' },
  { icon: Calculator, title: 'Split it any way', text: 'Equally, by amount, percent, shares, or item by item.' },
  { icon: Repeat, title: 'Rent posts itself', text: 'Repeating expenses are added at midnight, app closed or not.' },
  { icon: WifiOff, title: 'Works offline', text: 'Add with no signal. It syncs when you are back.' },
]

export function AuthScreen() {
  // An invite is almost always someone's first visit.
  const [mode, setMode] = useState<Mode>(incoming.invited ? 'signup' : 'signin')
  const [email, setEmail] = useState('')

  useEffect(() => {
    if (!incoming.error) return
    toast(/expired|invalid/i.test(incoming.error) ? 'That link has expired. Request a new one.' : incoming.error, 'error')
    incoming.error = null
  }, [])

  const shared = { email, setEmail, onMode: setMode }
  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.1fr_1fr]">
      <section className="aurora relative hidden flex-col justify-between p-12 lg:flex">
        <div className="flex items-center gap-3">
          <Logo className="size-11" />
          <span className="font-display text-2xl font-semibold">SplittyWise</span>
        </div>
        <div className="max-w-lg">
          <h1 className="font-display text-5xl leading-[1.05] font-semibold">
            Split the bill,
            <br />
            <span className="bg-gradient-to-r from-white to-violet-200 bg-clip-text text-transparent">keep the friends.</span>
          </h1>
          <div className="mt-10 grid gap-4">
            {FEATURES.map(({ icon: Icon, title, text }, i) => (
              <div key={title} className="flex animate-rise gap-4" style={{ animationDelay: `${i * 70}ms` }}>
                <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-white/12 ring-1 ring-white/20">
                  <Icon className="size-5" />
                </span>
                <div>
                  <p className="font-semibold">{title}</p>
                  <p className="text-sm text-white/70">{text}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
        <p className="text-xs text-white/50">You see only what you are part of. The database enforces it.</p>
      </section>

      <section className="flex items-center justify-center px-5 py-10">
        <div className="w-full max-w-sm animate-rise">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <Logo className="size-11" />
            <span className="font-display text-2xl font-semibold">SplittyWise</span>
          </div>
          {mode === 'signin' && <SignIn {...shared} />}
          {mode === 'signup' && <SignUp {...shared} />}
          {mode === 'verify' && <Verify {...shared} />}
          {mode === 'forgot' && <Forgot {...shared} />}
        </div>
      </section>
    </div>
  )
}

interface FormProps {
  email: string
  setEmail: (v: string) => void
  onMode: (m: Mode) => void
}

function Heading({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h2 className="text-3xl font-semibold">{title}</h2>
      <p className="mt-1 text-sm text-ink-3">{children}</p>
    </div>
  )
}

function EmailField({ email, setEmail, autoFocus }: { email: string; setEmail: (v: string) => void; autoFocus?: boolean }) {
  return (
    <Field label="Email">
      <input className="field" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus={autoFocus} />
    </Field>
  )
}

function SignIn({ email, setEmail, onMode }: FormProps) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim().toLowerCase(), password })
    setBusy(false)
    if (!error) return
    // A way forward, not just a rejection.
    if (/email not confirmed/i.test(error.message)) return onMode('verify')
    setError(humanize(error))
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <Heading title="Welcome back">Log in to see where you stand.</Heading>
      {error && <Notice tone="bad">{error}</Notice>}
      <EmailField email={email} setEmail={setEmail} autoFocus />
      <Field label="Password">
        <input className="field" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <div className="flex justify-end">
        <button type="button" className="text-sm font-medium text-brand-ink hover:underline" onClick={() => onMode('forgot')}>
          Forgot password?
        </button>
      </div>
      <Button type="submit" size="lg" className="w-full" loading={busy}>
        Log in
      </Button>
      <p className="pt-2 text-center text-sm text-ink-3">
        New here?{' '}
        <button type="button" className="font-semibold text-brand-ink hover:underline" onClick={() => onMode('signup')}>
          Create an account
        </button>
      </p>
    </form>
  )
}

/** Asked only so a refusal can say why. The database trigger is what enforces
 *  it, so if this cannot be reached the signup goes ahead regardless. */
async function signupGate(email: string): Promise<{ allowed: boolean; reason?: string } | null> {
  try {
    const res = await fetch('/.netlify/functions/signup-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    })
    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}

const REFUSED: Record<string, string> = {
  blocked: 'That email address cannot be used to create an account.',
  invite_only: 'SplittyWise is invite only just now. Ask whoever runs it to add you.',
}

function SignUp({ email, setEmail, onMode }: FormProps) {
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    const address = email.trim().toLowerCase()
    if (!name.trim()) return setError('What should your friends call you?')
    if (!isEmail(address)) return setError('That does not look like an email address.')
    if (password.length < MIN_PASSWORD) return setError(`Password must be at least ${MIN_PASSWORD} characters.`)

    setBusy(true)
    const gate = await signupGate(address)
    if (gate?.allowed === false) {
      setBusy(false)
      return setError(REFUSED[gate.reason ?? ''] ?? 'New accounts are closed just now. Try again later.')
    }
    const { data, error } = await supabase.auth.signUp({
      email: address,
      password,
      options: { data: { full_name: name.trim() }, emailRedirectTo: window.location.origin + '/' },
    })
    setBusy(false)
    if (error) return setError(humanize(error))
    // Supabase returns a decoy user with no identities for a taken address.
    if (data.user?.identities?.length === 0) return setError('That email already has an account. Log in, or reset your password.')
    if (!data.session) onMode('verify')
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <Heading title="Create your account">Free, and takes a minute.</Heading>
      {readPendingInvite() && <Notice>You have been invited. Create an account and you will be connected straight away.</Notice>}
      {error && <Notice tone="bad">{error}</Notice>}
      <Field label="Your name">
        <input className="field" autoComplete="name" required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <EmailField email={email} setEmail={setEmail} />
      <Field label="Password" hint={`At least ${MIN_PASSWORD} characters`}>
        <input className="field" type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <Button type="submit" size="lg" className="w-full" loading={busy}>
        Create account
      </Button>
      <p className="text-center text-sm text-ink-3">
        Already have one?{' '}
        <button type="button" className="font-semibold text-brand-ink hover:underline" onClick={() => onMode('signin')}>
          Log in
        </button>
      </p>
    </form>
  )
}

function Verify({ email, onMode }: FormProps) {
  const [busy, setBusy] = useState(false)
  const resend = async () => {
    setBusy(true)
    const { error } = await supabase.auth.resend({ type: 'signup', email: email.trim().toLowerCase() })
    setBusy(false)
    if (error) toast(humanize(error), 'error')
    else toast('Confirmation link sent again')
  }
  return (
    <div className="space-y-4">
      <Heading title="Check your email">
        We sent a confirmation link to <strong className="text-ink">{email}</strong>. Open it on this device and you will be signed in. Check spam too.
      </Heading>
      <Button className="w-full" loading={busy} onClick={resend}>
        Send it again
      </Button>
      <Button variant="ghost" className="w-full" onClick={() => onMode('signin')}>
        Back to log in
      </Button>
    </div>
  )
}

function Forgot({ email, setEmail, onMode }: FormProps) {
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), { redirectTo: window.location.origin + '/' })
    setBusy(false)
    if (error) return setError(humanize(error))
    setSent(true)
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <Heading title="Reset your password">We will email you a link to set a new one.</Heading>
      {error && <Notice tone="bad">{error}</Notice>}
      {sent ? (
        // The same answer either way, so the form cannot be used to find out who has an account.
        <Notice tone="good">If {email} has an account, a reset link is on its way. Open it on this device.</Notice>
      ) : (
        <>
          <EmailField email={email} setEmail={setEmail} autoFocus />
          <Button type="submit" size="lg" className="w-full" loading={busy}>
            Send reset link
          </Button>
        </>
      )}
      <Button variant="ghost" className="w-full" onClick={() => onMode('signin')}>
        Back to log in
      </Button>
    </form>
  )
}

/** After a recovery link: a new password must be set before anything else. */
export function ResetPassword() {
  const { passwordChanged, signOut, user } = useAuth()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    if (password.length < MIN_PASSWORD) return setError(`Password must be at least ${MIN_PASSWORD} characters.`)
    if (password !== confirm) return setError('Those two passwords are different.')
    setBusy(true)
    const { error } = await supabase.auth.updateUser({ password })
    setBusy(false)
    if (error) return setError(humanize(error))
    passwordChanged()
    toast('Password updated')
  }

  return (
    <div className="grid min-h-dvh place-items-center px-5">
      <form onSubmit={submit} className="card card-pad w-full max-w-sm animate-pop space-y-4">
        <Logo className="size-11" />
        <Heading title="Set a new password">{user?.email ? `For ${user.email}.` : 'Choose something you will remember.'}</Heading>
        {error && <Notice tone="bad">{error}</Notice>}
        <Field label="New password" hint={`At least ${MIN_PASSWORD} characters`}>
          <input className="field" type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
        </Field>
        <Field label="Confirm">
          <input className="field" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
        <Button type="submit" size="lg" className="w-full" loading={busy}>
          Save password
        </Button>
        <Button
          variant="ghost"
          className="w-full"
          onClick={() => {
            passwordChanged()
            void signOut()
          }}
        >
          Cancel and log out
        </Button>
      </form>
    </div>
  )
}
