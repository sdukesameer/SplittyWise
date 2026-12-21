import type { ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ChevronLeft } from 'lucide-react'

/** Goes back to where you came from, or to `to` when this page was opened
 *  directly (a link in an email has nothing behind it). */
export function BackBar({ to, label, children }: { to: string; label: string; children?: ReactNode }) {
  const navigate = useNavigate()
  const { key } = useLocation()
  return (
    <div className="mb-4 flex min-h-9 items-center gap-1">
      <button
        type="button"
        className="-ml-2 inline-flex items-center gap-1 rounded-xl px-2 py-1.5 text-sm font-medium text-ink-2 hover:bg-surface-2 hover:text-ink"
        onClick={() => (key === 'default' ? navigate(to, { replace: true }) : navigate(-1))}
      >
        <ChevronLeft className="size-4" /> {key === 'default' ? label : 'Back'}
      </button>
      <span className="ml-auto flex items-center gap-1">{children}</span>
    </div>
  )
}
