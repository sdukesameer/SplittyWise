import { confirmDialog } from '@/lib/confirm'
import { supabase } from '@/lib/supabase'
import { toast } from '@/lib/toast'
import { money, rupees } from '@/domain/money'
import type { Uuid } from '@/domain/types'

/** The schema decides whether it really is the most recent payment. */
export async function undoSettlement(ids: Uuid[], paise: number, refresh: () => Promise<unknown>) {
  const ok = await confirmDialog({
    title: 'Undo this payment?',
    message:
      `The ${money(paise)} goes back onto the balance, exactly as it was before the payment was recorded. ` +
      'Both of you are told, and the payment is kept on record as undone.\n\n' +
      'Only the most recent payment can be undone.',
    confirmLabel: 'Undo the payment',
  })
  if (!ok) return
  if (await undoAll(ids, refresh)) toast('Payment undone')
}

async function undoAll(ids: Uuid[], refresh: () => Promise<unknown>) {
  let failed: string | null = null
  for (const id of ids) {
    const { error } = await supabase.rpc('undo_settlement', { p_settlement: id })
    if (error) {
      failed = error.message
      break
    }
  }
  // Even after a failure: the ones before it did go through.
  await refresh()
  if (failed) toast(failed.replace(/^.*?:\s*/, ''), 'error')
  return !failed
}

/** Take back a payment the other person has not confirmed. It never counted. */
export async function cancelPayment(ids: Uuid[], refresh: () => Promise<unknown>) {
  if (await undoAll(ids, refresh)) toast('Payment taken back')
}

/** Say whether money you are told was paid to you arrived. */
export async function respondToPayment(ids: Uuid[], accept: boolean, refresh: () => Promise<unknown>, payer = '') {
  if (!accept) {
    const sure = await confirmDialog({
      title: 'You did not get this?',
      message: `The payment is removed and the balance stays as it is. ${payer} is told.`,
      confirmLabel: 'I did not get it',
      danger: true,
    })
    if (!sure) return
  }
  const { error } = await supabase.rpc('respond_settlements', { p_ids: ids, p_accept: accept })
  await refresh()
  if (error) return toast(error.message.replace(/^.*?:\s*/, ''), 'error')
  toast(accept ? 'Payment confirmed' : 'Payment removed', accept ? 'success' : undefined)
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
