import { buildCsv, type Scope } from '@/domain/insights'
import type { Ledger } from '@/domain/types'
import { toast } from './toast'

const BOM = '\ufeff'

export function downloadCsv(L: Ledger, scope: Scope, name: string) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'all'
  const csv = buildCsv(L, scope)
  // The byte-order mark is what makes Excel read ₹ and names correctly.
  const url = URL.createObjectURL(new Blob([csv.startsWith(BOM) ? csv : BOM + csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `splittywise-${slug}.csv`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  toast('Export downloaded')
}

/** The share sheet where there is one, the clipboard where there is not. */
export async function shareText(text: string) {
  if ('share' in navigator) {
    try {
      await navigator.share({ title: 'SplittyWise', text })
      return
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
    }
  }
  try {
    await navigator.clipboard.writeText(text)
    toast('Summary copied')
  } catch {
    toast('Could not share that from this browser', 'error')
  }
}
