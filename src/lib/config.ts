/** Public runtime settings, compiled in from scripts/app-config.mjs. */
export const config = __APP_CONFIG__
export const APP_VERSION = __APP_VERSION__

/** The browser goes through the proxy when one is set; the functions talk to Supabase directly. */
export const SUPABASE_BROWSER_URL = config.SUPABASE_PROXY_URL || config.SUPABASE_URL

/** The largest single expense the app accepts, in rupees. */
export const MAX_AMOUNT = 1_000_000
