/* A toast tells whoever holds the phone that something broke; this tells
   whoever has to fix it (Admin → Failures). Best effort: failing to report a
   failure must never become a failure. The schema caps rows per person. */

import { supabase } from './supabase'
import { toast } from './toast'

const seen = new Set<string>()
let lastShown = 0

/** Browser extensions throw into the page and look like us. A report nobody
 *  can act on buries the ones we can. */
export function isOurs(file: string | null | undefined, stack: string, origin: string): boolean {
  if (/(chrome|moz|safari-web)-extension:/.test((file ?? '') + stack)) return false
  if (file) return file.startsWith(origin)
  return !stack || !/https?:/.test(stack) || stack.includes(origin)
}

export function initErrorReports(userId: () => string | undefined) {
  const report = (message: string, file: string | null, stack: string, line?: number, col?: number) => {
    const uid = userId()
    if (!uid || seen.has(message) || !isOurs(file, stack, location.origin)) return
    seen.add(message)
    void supabase
      .from('error_reports')
      .insert({
        user_id: uid,
        message: message.slice(0, 500),
        source: file?.split('/').pop()?.slice(0, 200) ?? null,
        line: line ?? null,
        col: col ?? null,
        stack: stack.slice(0, 4000) || null,
        url: (location.origin + location.pathname).slice(0, 500),
        ua: navigator.userAgent.slice(0, 300),
      })
      .then(
        () => undefined,
        () => undefined,
      )
  }
  const surface = (detail: string) => {
    // One error usually cascades; do not bury the screen.
    if (Date.now() - lastShown < 4000) return
    lastShown = Date.now()
    toast(`Something broke: ${detail}`, 'error')
  }

  window.addEventListener('error', (e) => {
    const stack = String(e.error?.stack ?? '')
    if (!isOurs(e.filename, stack, location.origin)) return
    surface(e.message || 'unknown')
    report(e.message || 'unknown', e.filename || null, stack, e.lineno, e.colno)
  })
  window.addEventListener('unhandledrejection', (e) => {
    const reason = String(e.reason?.message ?? e.reason ?? 'unknown')
    const stack = String(e.reason?.stack ?? '')
    if (!isOurs(null, stack, location.origin)) return
    surface(reason)
    report('Unhandled rejection: ' + reason, null, stack)
  })
}
