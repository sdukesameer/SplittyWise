import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { LockKeyhole } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { disableLock, lockEnabled, unlock } from '@/lib/lock'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui'

/** Nothing of the ledger is painted until the lock is satisfied. */
export function LockGate({ children }: { children: ReactNode }) {
  const { signOut } = useAuth()
  const [locked, setLocked] = useState(lockEnabled)
  const [busy, setBusy] = useState(false)
  const asked = useRef(false)

  const attempt = useCallback(async () => {
    setBusy(true)
    const ok = await unlock()
    setBusy(false)
    if (ok) setLocked(false)
    else toast('Not recognised. Try again', 'error')
  }, [])

  // Ask straight away; iOS shows its sheet without a further tap.
  useEffect(() => {
    if (!locked || asked.current) return
    asked.current = true
    void attempt()
  }, [locked, attempt])

  if (!locked) return children
  return (
    <div className="grid min-h-dvh place-items-center px-6">
      <div className="w-full max-w-xs animate-rise text-center">
        <span className="mx-auto grid size-20 place-items-center rounded-[28px] bg-gradient-to-br from-brand to-brand-2 text-white shadow-xl shadow-brand/30">
          <LockKeyhole className="size-9" />
        </span>
        <h1 className="mt-6 text-2xl font-semibold">SplittyWise is locked</h1>
        <p className="mt-1 text-sm text-ink-3">Use Face ID, your fingerprint or your device PIN.</p>
        <Button size="lg" className="mt-6 w-full" loading={busy} onClick={attempt}>
          Unlock
        </Button>
        <Button
          variant="ghost"
          className="mt-2 w-full"
          onClick={() => {
            disableLock()
            void signOut()
          }}
        >
          Log out instead
        </Button>
      </div>
    </div>
  )
}
