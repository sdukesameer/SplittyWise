import { useState, type FormEvent } from 'react'
import { Link2 } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { isEmail } from '@/domain/people'
import { supabase } from '@/lib/supabase'
import { toast } from '@/lib/toast'
import { Button, Field, Sheet } from '@/components/ui'

const WHY: Record<string, string> = {
  no_user: 'No SplittyWise account uses that email yet. Send them an invite link instead.',
  self: 'That is your own email address.',
  already: 'You are already friends with them.',
}

export function AddFriendSheet({ open, onClose, onInvite }: { open: boolean; onClose: () => void; onInvite: () => void }) {
  const { refresh } = useAppData()
  const [email, setEmail] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const close = () => {
    setEmail('')
    setError(null)
    onClose()
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const address = email.trim().toLowerCase()
    if (!isEmail(address)) return setError('That does not look like an email address.')
    setBusy(true)
    setError(null)
    const { data, error } = await supabase.rpc('add_friend_by_email', { friend_email: address })
    if (error || !data?.ok) {
      setBusy(false)
      return setError(error?.message ?? WHY[data?.error] ?? 'Could not add them.')
    }
    await refresh()
    setBusy(false)
    toast(`${data.full_name} added`)
    close()
  }

  return (
    <Sheet open={open} onClose={close} title="Add a friend" size="sm">
      <form onSubmit={submit} className="space-y-4 pt-1" noValidate>
        <Field label="Their email address" error={error} hint="They need a SplittyWise account already.">
          <input
            className="field"
            type="email"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="friend@example.com"
            value={email}
            data-autofocus
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Button type="submit" className="w-full" loading={busy}>
          Add friend
        </Button>
        <Button variant="ghost" className="w-full" icon={<Link2 className="size-4" />} onClick={onInvite}>
          Invite with a link instead
        </Button>
      </form>
    </Sheet>
  )
}
