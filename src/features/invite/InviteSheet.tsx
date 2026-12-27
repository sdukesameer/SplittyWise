import { useEffect, useState } from 'react'
import { Copy, Share2 } from 'lucide-react'
import type { QueryClient } from '@tanstack/react-query'
import { supabase, errorMessage } from '@/lib/supabase'
import { invalidateLedger } from '@/lib/ledger'
import { clearPendingInvite, readPendingInvite } from '@/lib/legacy-links'
import { toast } from '@/lib/toast'
import { Button, Notice, Sheet, Spinner } from '@/components/ui'

/** A link carries a random token, not an encoded user id, so it cannot be
 *  forged to befriend someone without their say. */
export function InviteSheet({ open, onClose, group }: { open: boolean; onClose: () => void; group?: { id: string; name: string } }) {
  return (
    <Sheet open={open} onClose={onClose} title="Invite with a link" size="sm">
      <InviteLink key={group?.id} group={group} />
    </Sheet>
  )
}

/** Mounted only while the sheet is open, so each opening makes a fresh link. */
function InviteLink({ group }: { group?: { id: string; name: string } }) {
  const [url, setUrl] = useState('')
  const [error, setError] = useState<string | null>(null)
  const groupId = group?.id ?? null

  useEffect(() => {
    let alive = true
    void supabase.rpc('create_invite', { p_group_id: groupId }).then(({ data, error }) => {
      if (!alive) return
      if (error || !data?.ok) setError(errorMessage(error, 'Could not make a link. Try again in a moment.'))
      else setUrl(`${window.location.origin}/join/${data.token}`)
    })
    return () => {
      alive = false
    }
  }, [groupId])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      toast('Link copied')
    } catch {
      toast('Select the link and copy it', 'info')
    }
  }
  const share = () =>
    navigator
      .share({ title: 'SplittyWise', text: group ? `Join ${group.name} on SplittyWise` : 'Split expenses with me', url })
      .catch(() => undefined)

  if (error) return <Notice tone="bad">{error}</Notice>
  if (!url)
    return (
      <div className="grid h-32 place-items-center">
        <Spinner />
      </div>
    )
  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-2">
        {group ? (
          <>
            Anyone who opens this joins <strong className="text-ink">{group.name}</strong> and becomes your friend.
          </>
        ) : (
          'Anyone who opens this becomes your friend. They can sign up on the way in.'
        )}
      </p>
      <input className="field text-sm" readOnly value={url} aria-label="Invite link" onFocus={(e) => e.target.select()} />
      <p className="text-xs text-ink-3">Works for 14 days.</p>
      <div className="flex gap-2">
        <Button variant="secondary" className="flex-1" icon={<Copy className="size-4" />} onClick={copy}>
          Copy
        </Button>
        {'share' in navigator && (
          <Button className="flex-1" icon={<Share2 className="size-4" />} onClick={share}>
            Share
          </Button>
        )}
      </div>
    </div>
  )
}

const WHY: Record<string, string> = {
  invalid: 'That invite link is not valid.',
  expired: 'That invite link has expired. Ask for a fresh one.',
  self: 'That was your own invite link.',
}

/** Once signed in, use an invite opened earlier. Safe when there is none. */
export async function redeemPendingInvite(qc: QueryClient, me: string) {
  const token = readPendingInvite()
  if (!token) return
  // Cleared first, so a double call cannot redeem twice.
  clearPendingInvite()
  const { data, error } = await supabase.rpc('redeem_invite', { p_token: token })
  if (error) return toast(`Could not use that invite: ${error.message}`, 'error')
  if (!data?.ok) return toast(WHY[data?.error] ?? 'That invite could not be used', 'error')
  toast(data.joined_group ? `You joined ${data.group}` : `You and ${data.inviter} are now friends`)
  await invalidateLedger(qc, me)
}
