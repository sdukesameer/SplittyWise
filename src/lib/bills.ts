/* Bills waiting for their amount: a repeating expense whose figure changes
   leaves one of these on its day instead of an expense. */

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Bill, Uuid } from '@/domain/types'
import { useAppData } from './app-data'
import { billsKey } from './ledger'
import { supabase } from './supabase'

const BILL_COLUMNS = 'id, rule_id, group_id, payer_id, amount, description, emoji, category, split_mode, splits, notes, due_on, ask, created_by'

/** Everything still waiting that I can see, oldest first. */
export function useBills() {
  const { L, me } = useAppData()
  const { data, isFetching, isError } = useQuery({
    queryKey: billsKey(me),
    queryFn: async () => {
      const { data, error } = await supabase.from('pending_bills').select(BILL_COLUMNS).is('filled_at', null).is('skipped_at', null).order('due_on', { ascending: true })
      if (error) throw error
      return data as unknown as Bill[]
    },
  })
  // One filled in while offline is on its way: asking again would be wrong.
  const bills = useMemo(() => (data ?? []).filter((b) => !L.expenses.some((e) => e.id === b.id || e.fills === b.id)), [data, L.expenses])
  return { bills, loading: isFetching, failed: isError }
}

/** Skipping is for whoever is asked, and whoever set it up. The database agrees. */
export const maySkip = (b: Bill, me: Uuid) => b.created_by === me || b.ask.includes(me)
