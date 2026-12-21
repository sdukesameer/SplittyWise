// ---------------------------------------------------------------------------
//  People: who someone is called here, their generated avatar, and the
//  preference switches on a profile
// ---------------------------------------------------------------------------

import type { Ledger, Profile, Uuid } from './types'

export interface PersonView {
  id: Uuid
  /** 'You' for me; your nickname for them when you set one; else their name. */
  full_name: string
  /** Their own name, present only when a nickname replaced it. */
  real_name?: string
  email: string
  avatar_emoji: string | null
  avatar_path: string | null
  upi_id: string | null
}

/**
 * Display details for anyone in the ledger. What you call them wins over
 * what they call themselves, everywhere. A profile we may not read shows as
 * "Someone" rather than breaking the screen.
 */
export function person(
  L: Pick<Ledger, 'me' | 'people' | 'nicknames'>,
  id: Uuid,
  myProfile?: Partial<Profile> | null,
): PersonView {
  if (id === L.me) {
    const mine = myProfile || {}
    // avatar_path was once missing here, so your own photo never appeared
    // in any list — only your emoji — however well it had uploaded.
    return {
      id,
      full_name: 'You',
      email: mine.email || '',
      avatar_emoji: mine.avatar_emoji ?? null,
      avatar_path: mine.avatar_path || null,
      upi_id: mine.upi_id || null,
    }
  }
  const found = L.people[id]
  if (!found) {
    return { id, full_name: 'Someone', email: '', avatar_emoji: '👤', avatar_path: null, upi_id: null }
  }

  const base: PersonView = {
    id: found.id,
    full_name: found.full_name,
    email: found.email,
    avatar_emoji: found.avatar_emoji,
    avatar_path: found.avatar_path,
    upi_id: found.upi_id,
  }
  const nick = (L.nicknames || {})[id]
  if (!nick) return base
  return { ...base, full_name: nick, real_name: found.full_name }
}

/** FNV-1a, so the same id always draws the same avatar. */
export function hashString(str: string): number {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h)
}

export interface AvatarArt {
  /** Background circle colour. */
  base: string
  mid: string
  top: string
  /** Which of the four shape sets (0-3) to draw. */
  variant: number
  /** Degrees to rotate the shapes about the centre. */
  rot: number
}

/**
 * Deterministic abstract art from a user id: the colours, shape set and
 * rotation. A photograph beats an emoji, which beats this; the view decides
 * which to draw. Shapes for a 44×44 viewBox, by variant:
 *   0: M0 26 L44 6 L44 44 L0 44 Z (mid) + M0 36 L44 20 L44 44 L0 44 Z (top, .62)
 *   1: M22 0 A22 22 0 0 1 40 34 Z (mid) + circle 14,30 r11 (top, .55)
 *   2: M44 12 L0 32 L0 0 L44 0 Z (mid) + M44 2 L10 0 L44 0 Z (top, .7)
 *   3: rect 0,18 44×26 (mid) + M0 18 L22 4 L44 18 Z (top, .6)
 */
export function avatarArt(id: string | null | undefined): AvatarArt {
  const h = hashString(String(id || 'x'))
  const hue = h % 360
  const hue2 = (hue + 35 + ((h >> 5) % 90)) % 360
  return {
    base: 'hsl(' + hue + ' 58% 32%)',
    mid: 'hsl(' + hue2 + ' 66% 52%)',
    top: 'hsl(' + hue2 + ' 78% 72%)',
    variant: (h >> 3) % 4,
    rot: (h >> 7) % 360,
  }
}

/** Whether a kind of notification is on. Absent means on: a new event type should not be silently muted. */
export function notifyAllows(profile: Pick<Profile, 'notify_prefs'> | null | undefined, type: string): boolean {
  const prefs = (profile && profile.notify_prefs) || {}
  return prefs[type] !== false
}

/** Whether an optional row of the add-expense form is shown. */
export function formShows(profile: Pick<Profile, 'ui_prefs'> | null | undefined, key: string): boolean {
  const prefs = (profile && profile.ui_prefs) || {}
  return prefs['hide_' + key] !== true
}

/**
 * Deliberately loose. The authoritative check is the confirmation email
 * actually arriving; a strict regex only rejects valid addresses.
 */
export function isEmail(v: unknown): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v).trim())
}
