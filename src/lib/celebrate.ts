/* Clearing a balance is the whole point of the app: confetti and a haptic
   tap, drawn by hand so it works offline. */

import { haptic, toast } from './toast'

const COLOURS = ['--color-brand', '--color-brand-2', '--color-good', '--color-warn', '--color-info']

export function celebrate(message?: string) {
  if (message) toast(message)
  haptic([12, 40, 18])
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  canvas.setAttribute('aria-hidden', 'true')
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:300'
  document.body.appendChild(canvas)

  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const w = (canvas.width = Math.floor(window.innerWidth * dpr))
  const h = (canvas.height = Math.floor(window.innerHeight * dpr))
  const css = getComputedStyle(document.documentElement)
  const colours = COLOURS.map((c) => css.getPropertyValue(c).trim() || '#7c6cff')

  // Two fountains from the lower corners: celebration, not collapse.
  const pieces = Array.from({ length: 90 }, (_, i) => ({
    x: w * (i % 2 ? 0.88 : 0.12),
    y: h * 1.02,
    vx: ((i % 2 ? -1 : 1) * (2.2 + Math.random() * 3.4) + (Math.random() - 0.5) * 1.1) * dpr,
    vy: -(11 + Math.random() * 7) * dpr,
    size: (4 + Math.random() * 5) * dpr,
    spin: (Math.random() - 0.5) * 0.34,
    angle: Math.random() * Math.PI,
    colour: colours[i % colours.length],
  }))

  const FRAMES = 150
  let frame = 0
  const tick = () => {
    ctx.clearRect(0, 0, w, h)
    frame++
    let alive = 0
    ctx.globalAlpha = Math.min(1, Math.max(0, (FRAMES - frame) / (FRAMES / 3)))
    for (const p of pieces) {
      p.vy += 0.34 * dpr
      p.vx *= 0.988
      p.x += p.vx
      p.y += p.vy
      p.angle += p.spin
      if (p.y > h + 40 * dpr) continue
      alive++
      ctx.save()
      ctx.translate(p.x, p.y)
      ctx.rotate(p.angle)
      ctx.fillStyle = p.colour
      ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2)
      ctx.restore()
    }
    if (alive && frame < FRAMES) requestAnimationFrame(tick)
    else canvas.remove()
  }
  requestAnimationFrame(tick)
}
