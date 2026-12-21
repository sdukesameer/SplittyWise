import { cn } from '@/lib/cn'
import { useAppData } from '@/lib/app-data'
import { avatarArt } from '@/domain/people'
import type { Uuid } from '@/domain/types'

const SIZES = { sm: 'size-8 text-base', md: 'size-10 text-xl', lg: 'size-20 text-4xl' }

function Art({ variant, mid, top }: { variant: number; mid: string; top: string }) {
  if (variant === 0)
    return (
      <>
        <path d="M0 26 L44 6 L44 44 L0 44 Z" fill={mid} />
        <path d="M0 36 L44 20 L44 44 L0 44 Z" fill={top} opacity=".62" />
      </>
    )
  if (variant === 1)
    return (
      <>
        <path d="M22 0 A22 22 0 0 1 40 34 Z" fill={mid} />
        <circle cx="14" cy="30" r="11" fill={top} opacity=".55" />
      </>
    )
  if (variant === 2)
    return (
      <>
        <path d="M44 12 L0 32 L0 0 L44 0 Z" fill={mid} />
        <path d="M44 2 L10 0 L44 0 Z" fill={top} opacity=".7" />
      </>
    )
  return (
    <>
      <rect y="18" width="44" height="26" fill={mid} />
      <path d="M0 18 L22 4 L44 18 Z" fill={top} opacity=".6" />
    </>
  )
}

/** A photo beats a chosen emoji, which beats art generated from the id. */
export function Avatar({ id, size = 'md', className }: { id: Uuid; size?: keyof typeof SIZES; className?: string }) {
  const { person, avatarUrl } = useAppData()
  const p = person(id)
  const url = avatarUrl(p.avatar_path)
  const box = cn('grid shrink-0 place-items-center overflow-hidden rounded-full bg-surface-3 leading-none', SIZES[size], className)

  if (url) return <img src={url} alt="" loading="lazy" decoding="async" className={cn(box, 'object-cover')} />
  if (p.avatar_emoji && p.avatar_emoji !== '🙂')
    return (
      <span aria-hidden className={box}>
        {p.avatar_emoji}
      </span>
    )

  const art = avatarArt(id)
  return (
    <span aria-hidden className={box}>
      <svg viewBox="0 0 44 44" className="size-full">
        <rect width="44" height="44" fill={art.base} />
        <g transform={`rotate(${art.rot} 22 22)`}>
          <Art variant={art.variant} mid={art.mid} top={art.top} />
        </g>
      </svg>
    </span>
  )
}
