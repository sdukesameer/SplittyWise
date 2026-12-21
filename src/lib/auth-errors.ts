export const MIN_PASSWORD = 8

export const isEmail = (text: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(text)

/** Supabase's messages are written for developers. These are for whoever is
 *  standing in a restaurant trying to log in. */
export function humanize(error: unknown): string {
  const raw = (error as { message?: string } | null)?.message || 'Something went wrong.'
  const m = raw.toLowerCase()
  const has = (...bits: string[]) => bits.some((b) => m.includes(b))

  if (has('invalid login credentials')) return 'That email and password do not match.'
  if (has('email not confirmed')) return 'Confirm your email first. Open the link we sent you, and check spam.'
  if (has('user already registered', 'already been registered')) return 'That email already has an account. Log in instead.'
  if (has('new password should be different')) return 'That is your current password. Pick a different one.'
  if (has('auth session missing', 'invalid claim')) return 'This reset link has expired. Request a fresh one.'
  if (has('email rate limit', 'over_email_send_rate_limit')) return 'Too many emails sent just now. Wait a few minutes and try again.'
  if (has('for security purposes'))
    return raw.replace(/^For security purposes, you can only request this after/i, 'Please wait').replace(/\.$/, ' before trying again.')
  if (has('failed to fetch', 'networkerror', 'load failed')) return 'No connection. Check your internet and try again.'
  if (has('password should be at least')) return `Password must be at least ${MIN_PASSWORD} characters.`
  // The account is created, the confirmation fails to send, and the whole
  // thing is rolled back. Nothing is wrong with what the person typed.
  if (has('error sending', 'unexpected_failure'))
    return 'SplittyWise could not send the email. Nothing is wrong with your details: whoever runs this needs to fix the mail settings.'
  if (has('database error saving new user'))
    return 'Signups are closed, or this address is not allowed. Ask whoever runs SplittyWise to let you in.'
  return raw
}
