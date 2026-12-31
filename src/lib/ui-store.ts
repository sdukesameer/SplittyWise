import { useSyncExternalStore } from 'react'
import type { Bill, Uuid } from '@/domain/types'

/* App-wide overlays that can be opened from anywhere: the add button, a
   keyboard shortcut, a home-screen shortcut, a notification, a friend or
   group page. One store, so there is only ever one of each open. */

export interface AddPrefill {
  friendId?: Uuid
  groupId?: Uuid
  /** Open straight into the receipt scanner. */
  scan?: boolean
  /** Give this waiting bill its amount. */
  bill?: Bill
}

/** What to settle: everything with one friend, a whole group (null is the
 *  non-group bucket), or one payment with the figures already known. */
export type SettleTarget =
  | { kind: 'friend'; friendId: Uuid }
  | { kind: 'group'; groupId: Uuid | null }
  | { kind: 'payment'; friendId: Uuid; groupId: Uuid | null; amountPaise: number; iPay: boolean }

interface UiState {
  add: AddPrefill | null
  /** Expense id being edited. */
  edit: Uuid | null
  settle: SettleTarget | null
  search: boolean
}

let state: UiState = { add: null, edit: null, settle: null, search: false }
const listeners = new Set<() => void>()
const set = (patch: Partial<UiState>) => {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}

export const openAdd = (prefill: AddPrefill = {}) => set({ add: prefill })
export const closeAdd = () => set({ add: null })
export const openEdit = (id: Uuid) => set({ edit: id })
export const closeEdit = () => set({ edit: null })
export const openSettle = (target: SettleTarget) => set({ settle: target })
export const closeSettle = () => set({ settle: null })
export const openSearch = () => set({ search: true })
export const closeSearch = () => set({ search: false })

export function useUi() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
  )
}
