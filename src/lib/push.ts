/* ---------------------------------------------------------------------------
   Phone notifications (Web Push)

   Android, desktop, and iPhone 16.4+ — but on iPhone ONLY when opened from
   the Home Screen icon, so the switch explains how to install rather than
   failing. Per device, not per account.
   --------------------------------------------------------------------------- */

import { supabase } from './supabase'

export type PushStatus = 'on' | 'off' | 'denied' | 'ios-install' | 'unsupported'

const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
const standalone =
  window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

function bytes(b64: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4)
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

// getRegistration rather than .ready: .ready never resolves where the worker
// did not register, and the switch would hang.
const registration = async () => (supported ? navigator.serviceWorker.getRegistration() : undefined)
const current = async () => (await registration())?.pushManager.getSubscription() ?? null

export async function pushStatus(): Promise<PushStatus> {
  if (isIOS && !standalone) return 'ios-install'
  if (!supported) return 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  try {
    return (await current()) ? 'on' : 'off'
  } catch {
    return 'off'
  }
}

async function save(sub: PushSubscription) {
  const j = sub.toJSON()
  const { error } = await supabase.rpc('save_push_subscription', {
    p_endpoint: j.endpoint,
    p_p256dh: j.keys?.p256dh,
    p_auth: j.keys?.auth,
    p_ua: navigator.userAgent,
  })
  if (error) throw new Error(error.message)
}

/** Must run from a tap: iOS only shows the permission sheet for one. */
export async function enablePush() {
  const res = await fetch('/.netlify/functions/notify-push').catch(() => null)
  const body: { publicKey?: string } = res?.ok ? await res.json().catch(() => ({})) : {}
  if (!body.publicKey) throw new Error('Phone notifications are not set up on this site yet')

  const permission = await Notification.requestPermission()
  if (permission === 'denied') throw new Error('Notifications are blocked. Allow them for SplittyWise in your phone settings')
  if (permission !== 'granted') throw new Error('Permission was not given')

  const reg = await registration()
  if (!reg) throw new Error('The app is still installing. Try again in a moment')

  const want = bytes(body.publicKey)
  let sub = await reg.pushManager.getSubscription()
  // One made under a different server key cannot be used, and subscribe()
  // refuses to replace it, so drop it first.
  if (sub?.options.applicationServerKey) {
    const had = new Uint8Array(sub.options.applicationServerKey)
    if (had.length !== want.length || had.some((b, i) => b !== want[i])) {
      await sub.unsubscribe()
      sub = null
    }
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want })
  await save(sub)
}

export async function disablePush() {
  const sub = await current()
  if (!sub) return
  await supabase.rpc('remove_push_subscription', { p_endpoint: sub.endpoint })
  await sub.unsubscribe()
}

/** On sign-in: this device belongs to whoever is signed in now. Covers a
 *  browser that rotated its subscription, and a phone that changed hands. */
export async function syncPush() {
  try {
    const sub = await current()
    if (sub) await save(sub)
  } catch {
    /* the switch shows the truth when it is next opened */
  }
}
