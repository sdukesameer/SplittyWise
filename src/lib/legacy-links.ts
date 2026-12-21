/* ---------------------------------------------------------------------------
   Links from before the React app

   The vanilla app routed on the hash, and those links live on in people's
   inboxes, phone notifications and chats: "#/expense/<id>", "#/recurring",
   and invites as "#/join/<token>". Each is translated to a path once, before
   the router reads the URL.

   Imported first in main.tsx, because the Supabase client also reads the
   hash (to finish an email sign-in) and clears it afterwards.
   --------------------------------------------------------------------------- */

const INVITE_KEY = 'splittywise.invite'

const SAME = ['friends', 'groups', 'activity', 'account', 'insights', 'recurring', 'categories', 'trash', 'help']

/** The path an old hash route now lives at, or null if it is not one. */
export function translateHash(hash: string): string | null {
  const m = hash.match(/^#\/([a-z-]+)(?:\/([^/?#]+))?/)
  if (!m) return null
  const [, name, id] = m
  if (id) {
    if (name === 'friend') return `/friends/${id}`
    if (name === 'group') return `/groups/${id}`
    if (name === 'gsettings') return `/groups/${id}/settings`
    if (name === 'expense') return `/expense/${id}`
  }
  if (SAME.includes(name)) return `/${name}`
  return '/'
}

/** The token in an invite link, whichever style it is. */
export function inviteToken(pathname: string, hash: string): string | null {
  const m = hash.match(/^#\/join\/([A-Za-z0-9_-]{8,64})/) ?? pathname.match(/^\/join\/([A-Za-z0-9_-]{8,64})/)
  return m ? m[1] : null
}

export interface IncomingLink {
  /** Arrived from a password-reset email. */
  recovery: boolean
  /** What Supabase said about a dead or already-used email link. */
  error: string | null
  invited: boolean
}

function capture(): IncomingLink {
  const { hash, pathname } = window.location
  const out: IncomingLink = { recovery: /type=recovery/.test(hash), error: null, invited: false }

  const token = inviteToken(pathname, hash)
  if (token) {
    storePendingInvite(token)
    out.invited = true
    window.history.replaceState(null, '', '/')
    return out
  }

  const failed = hash.match(/error_description=([^&]+)/)
  if (failed) {
    out.error = decodeURIComponent(failed[1].replace(/\+/g, ' '))
    window.history.replaceState(null, '', '/')
    return out
  }

  const path = translateHash(hash)
  if (path) window.history.replaceState(null, '', path)
  return out
}

export function readPendingInvite(): string {
  try {
    return localStorage.getItem(INVITE_KEY) ?? ''
  } catch {
    return ''
  }
}

export function storePendingInvite(token: string) {
  try {
    localStorage.setItem(INVITE_KEY, token)
  } catch {
    /* private mode */
  }
}

export function clearPendingInvite() {
  try {
    localStorage.removeItem(INVITE_KEY)
  } catch {
    /* ignore */
  }
}

export const incoming: IncomingLink =
  typeof window === 'undefined' ? { recovery: false, error: null, invited: false } : capture()
