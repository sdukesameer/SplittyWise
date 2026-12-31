import { supabase } from '@/lib/supabase'
import { toast } from '@/lib/toast'

/** Adds whatever of mine is due. The database does this on its own at
 *  midnight; this covers a rule just moved to today, and a missed run. */
export async function runDueRecurring(refresh: () => Promise<unknown>) {
  const { data, error } = await supabase.rpc('run_due_recurring')
  // Offline, or nothing deployed to answer: the next run picks it up.
  if (error || !data) return
  if (data.blank > 0) await refresh()
  if (data.posted > 0) {
    toast(data.posted === 1 ? 'Added 1 repeating expense' : `Added ${data.posted} repeating expenses`)
    await refresh()
  } else if (data.failed > 0) toast('A repeating expense could not be added. The reason is under Account, Repeating expenses', 'error')
}
