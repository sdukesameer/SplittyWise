import { confirmDialog } from '@/lib/confirm'
import { supabase } from '@/lib/supabase'
import { toast } from '@/lib/toast'
import { money, rupees } from '@/domain/money'
import type { Uuid } from '@/domain/types'

/** The schema decides whether it really is the most recent payment. */
export async function undoSettlement(id: Uuid, paise: number, refresh: () => Promise<unknown>) {
  const ok = await confirmDialog({
    title: 'Undo this payment?',
    message:
      `The ${money(paise)} goes back onto the balance, exactly as it was before the payment was recorded. ` +
      'Both of you are told, and the payment is kept on record as undone.\n\n' +
      'Only the most recent payment can be undone.',
    confirmLabel: 'Undo the payment',
  })
  if (!ok) return
  const { error } = await supabase.rpc('undo_settlement', { p_settlement: id })
  if (error) return toast(error.message.replace(/^.*?:\s*/, ''), 'error')
  await refresh()
  toast('Payment undone')
}

const WHY: Record<string, string> = {
  too_soon: 'You reminded them recently. Give it a few hours.',
  self: 'That is you.',
  stranger: 'You are not connected to them.',
}

export async function nudge(userId: Uuid, groupId: Uuid | null, paise: number, name: string) {
  const { data, error } = await supabase.rpc('nudge', { p_user_id: userId, p_group_id: groupId, p_amount: rupees(paise) })
  if (error) return toast(error.message, 'error')
  if (!data?.ok) return toast(WHY[data?.error] ?? 'Could not send that', 'error')
  toast(`Reminder sent to ${name}`)
}
