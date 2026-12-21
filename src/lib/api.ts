import { supabase } from './supabase'

/** POST to one of our Netlify functions as the signed-in person. Throws with
 *  whatever the function said, which is written to be read. */
export async function callFunction<T>(name: string, body: unknown = {}): Promise<T> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('Your session has expired. Sign in again.')
  let res: Response
  try {
    res = await fetch(`/.netlify/functions/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    })
  } catch {
    throw new Error('Could not reach the server. Check your connection.')
  }
  const out = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(out.error || (res.status === 404 ? 'That is not set up on this site yet.' : `That failed (${res.status}).`))
  return out
}
