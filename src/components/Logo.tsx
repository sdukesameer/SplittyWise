import { useId } from 'react'

/** The mark: a bill torn in two. The app icons are the same drawing, from scripts/make-icons.py. */
export function Logo({ className }: { className?: string }) {
  const id = useId()
  return (
    <svg viewBox="0 0 512 512" className={className} aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffa63d" />
          <stop offset="1" stopColor="#ee3f5c" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="144" fill={`url(#${id})`} />
      <g fill="none" stroke="#f4633a" strokeWidth="20" strokeLinecap="round">
        <g transform="translate(-16 6) rotate(-7 190 400)">
          <path d="M144 112H262L236 150L264 188L236 226L264 264L236 302L264 340L236 378L246 404L221 384L196 404L171 384L146 404L124 386V132Q124 112 144 112Z" fill="#fff" stroke="none" />
          <path d="M158 176H202M158 232H190M158 288H202" />
        </g>
        <g transform="translate(16 6) rotate(7 322 400)">
          <path d="M262 112H368Q388 112 388 132V386L366 404L341 384L316 404L291 384L246 404L236 378L264 340L236 302L264 264L236 226L264 188L236 150Z" fill="#ffe3d3" stroke="none" />
          <path d="M306 176H354M322 232H354M306 288H354" />
        </g>
      </g>
    </svg>
  )
}
