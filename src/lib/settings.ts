/* Device-only preferences: never synced, because they describe this screen.
   Anything that should follow the person between devices lives on their
   profiles row (ui_prefs, notify_prefs, email_cadence). */
export type ThemePref = 'system' | 'light' | 'dark'

const PREFIX = 'splittywise:device:'

export function readDevicePref<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(PREFIX + key)
    return raw === null ? fallback : (JSON.parse(raw) as T)
  } catch {
    return fallback
  }
}

export function writeDevicePref(key: string, value: unknown) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value))
  } catch {
    /* private mode */
  }
}
