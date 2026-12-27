import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

/** A paper bill with a torn lower edge. Used for the one figure a screen is about. */
export function Bill({ stub, children, className }: { stub?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={className}>
      <div className="bill">
        <div className={cn('px-5 pt-5 sm:px-6 sm:pt-6', stub ? 'pb-4' : 'pb-6')}>{children}</div>
      </div>
      {stub && (
        <div className="bill-stub">
          <div className="px-5 pt-2 pb-4 sm:px-6">{stub}</div>
        </div>
      )}
    </section>
  )
}

export function BillLine({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <p className="bill-line text-sm">
      <span className="text-ink-2">{label}</span>
      <span className="num">{children}</span>
    </p>
  )
}
