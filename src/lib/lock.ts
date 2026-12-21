/* Locking the app behind Face ID or a fingerprint, using the platform
   authenticator. Signing out is always a way past it: being locked out of
   your own ledger by a lost credential would be worse than the risk. */

const KEY = 'splittywise.lock'
const CRED = 'splittywise.lockCred'

export const lockAvailable = 'PublicKeyCredential' in window && !!navigator.credentials && window.isSecureContext

const read = (key: string) => {
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}
export const lockEnabled = () => lockAvailable && read(KEY) === '1'

const random = () => crypto.getRandomValues(new Uint8Array(32))

function toBytes(b64: string): Uint8Array<ArrayBuffer> {
  const raw = atob(b64.replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}
const toB64 = (buf: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** Null when it worked, otherwise what to tell the person. */
export async function enableLock(user: { id: string; email: string; name: string }): Promise<string | null> {
  if (!lockAvailable) return 'This device cannot do that'
  try {
    const cred = (await navigator.credentials.create({
      publicKey: {
        challenge: random(),
        rp: { name: 'SplittyWise' },
        user: { id: new TextEncoder().encode(user.id), name: user.email || 'you', displayName: user.name || 'You' },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
        timeout: 60000,
        attestation: 'none',
      },
    })) as PublicKeyCredential | null
    if (!cred) return 'Cancelled'
    localStorage.setItem(CRED, toB64(cred.rawId))
    localStorage.setItem(KEY, '1')
    return null
  } catch (err) {
    return (err as Error).name === 'NotAllowedError' ? 'Cancelled' : 'Could not set that up on this device'
  }
}

export function disableLock() {
  try {
    localStorage.removeItem(KEY)
    localStorage.removeItem(CRED)
  } catch {
    /* ignore */
  }
}

export async function unlock(): Promise<boolean> {
  const id = read(CRED)
  try {
    return !!(await navigator.credentials.get({
      publicKey: {
        challenge: random(),
        allowCredentials: id ? [{ type: 'public-key', id: toBytes(id) }] : [],
        userVerification: 'required',
        timeout: 60000,
      },
    }))
  } catch {
    return false
  }
}
