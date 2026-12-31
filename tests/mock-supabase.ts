/* ---------------------------------------------------------------------------
   An in-memory stand-in for @supabase/supabase-js, for the browser suite and
   for looking at the UI without a database (npm run dev:mock).

   It is aliased in only by `--mode e2e` (vite.config.ts), so it can never
   reach the production bundle. It implements the slice of the client the app
   uses, with a small flat and a trip as data. Offline it fails the way fetch
   does, so the outbox can be exercised.
   --------------------------------------------------------------------------- */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ME = id(1)
const RAVI = id(2)
const MEERA = id(3)
const KABIR = id(4)
const FLAT = id(101)
const GOA = id(102)
const BILL = id(9100)

const USER = { id: ME, email: 'asha@example.com', user_metadata: { full_name: 'Asha Rao' }, app_metadata: {}, aud: 'authenticated', created_at: '2026-01-01T00:00:00Z' }

/* The clock the seed is built around: the suite may pin Date to this too. */
const NOW = new Date((globalThis as any).__E2E_NOW__ ?? Date.now())
const day = (back: number) => new Date(NOW.getTime() - back * 86400e3 + 5.5 * 3600e3).toISOString().slice(0, 10)
const at = (back: number, hour = 10) => new Date(NOW.getTime() - back * 86400e3 - hour * 60e3).toISOString()

function seed(): Record<string, Row[]> {
  const profile = (uid: string, full_name: string, email: string, avatar_emoji: string | null, over: Row = {}) => ({
    id: uid, full_name, email, avatar_emoji, avatar_path: null, upi_id: null, notify_prefs: {}, ui_prefs: {}, email_notify: false, email_cadence: 'off', email_hour: 8, is_admin: false, created_at: at(200), ...over,
  })
  let n = 200
  const split = (total: number, who: string[]) => {
    const paise = Math.round(total * 100)
    const base = Math.floor(paise / who.length)
    return who.map((user_id, i) => ({ user_id, amount: ((base + (i < paise - base * who.length ? 1 : 0)) / 100).toFixed(2) }))
  }
  const expense = (back: number, description: string, emoji: string, category: string, total: number, payer_id: string, who: string[], group_id: string | null = null, over: Row = {}) => ({
    id: id(n++), group_id, payer_id, amount: total.toFixed(2), description, emoji, category, split_mode: 'equal', notes: null, items: null, expense_date: day(back), created_at: at(back), created_by: payer_id, deleted_at: null,
    expense_splits: split(total, who), expense_payers: [{ user_id: payer_id, amount: total.toFixed(2) }], ...over,
  })
  const flat = [ME, RAVI, MEERA]
  const expenses = [
    expense(0, 'Blinkit groceries', '🛒', 'Groceries', 642, ME, flat, FLAT),
    expense(1, 'Dinner at Toit', '🍽️', 'Food', 2460, RAVI, flat, FLAT, { notes: 'Meera had the dessert' }),
    expense(3, 'Uber to the airport', '🚕', 'Transport', 840, ME, [ME, KABIR]),
    expense(6, 'Wifi', '📶', 'Bills', 999, MEERA, flat, FLAT),
    expense(12, 'Movie tickets', '🎬', 'Entertainment', 1180, KABIR, [ME, KABIR]),
    ...[0, 1, 2, 3, 4].map((m) => expense(20 + m * 30, 'Rent', '🏠', 'Rent', 36000, ME, flat, FLAT)),
    ...[0, 1, 2, 3, 4].map((m) => expense(24 + m * 30, 'Electricity', '💡', 'Bills', 1500 + m * 130, RAVI, flat, FLAT)),
    ...[0, 1, 2].map((m) => expense(27 + m * 30, 'Cook', '🧑‍🍳', 'Food', 6000, MEERA, flat, FLAT)),
    expense(95, 'Beach shack', '🏖️', 'Food', 3000, KABIR, [ME, KABIR], GOA),
    expense(9, 'Added by mistake', '🧾', 'General', 100, ME, [ME, RAVI], null, { deleted_at: at(8) }),
  ]
  const settlement = (back: number, from_user: string, amount: number, group_id: string | null, to_user = ME) => ({ id: id(n++), group_id, from_user, to_user, amount: amount.toFixed(2), note: null, settled_on: day(back), created_by: from_user, created_at: at(back), confirmed_at: at(back), deleted_at: null })
  const group = (gid: string, name: string, emoji: string, group_type: string, over: Row = {}) => ({ id: gid, name, emoji, group_type, simplify_debts: true, cover_path: null, whiteboard: null, settle_up_day: null, rounding: 'paise', created_by: ME, created_at: at(180), ...over })
  const note = (back: number, type: string, title: string, body: string | null, actor_id: string, over: Row = {}) => ({ id: id(n++), user_id: ME, actor_id, type, title, body, group_id: null, expense_id: null, is_read: back > 1, created_at: at(back), ...over })
  return {
    profiles: [
      profile(ME, 'Asha Rao', USER.email, '🦊', { is_admin: true, upi_id: 'asha@okhdfcbank' }),
      profile(RAVI, 'Ravi Kumar', 'ravi@example.com', '🐼', { upi_id: 'ravi@okicici' }),
      profile(MEERA, 'Meera Iyer', 'meera@example.com', null),
      profile(KABIR, 'Kabir Singh with a rather long surname', 'kabir@example.com', '🎸'),
    ],
    friendships: [RAVI, MEERA, KABIR].map((user_b) => ({ user_a: ME, user_b })),
    groups: [group(FLAT, 'Flat 4B', '🏠', 'home', { settle_up_day: 5, whiteboard: 'Wifi password is on the fridge' }), group(GOA, 'Goa trip', '✈️', 'trip', { cover_path: `${GOA}/cover.png` })],
    group_members: [...flat.map((user_id) => ({ group_id: FLAT, user_id })), ...[ME, KABIR].map((user_id) => ({ group_id: GOA, user_id }))].map((m) => ({ ...m, role: m.user_id === ME ? 'owner' : 'member', default_split_mode: null })),
    expenses,
    settlements: [settlement(15, RAVI, 20000, FLAT), settlement(90, ME, 1500, GOA, KABIR)],
    user_categories: [
      { id: id(n++), user_id: ME, name: 'Food', emoji: '🍽️', budget_paise: 500000, is_custom: false, sort_order: 1 },
      { id: id(n++), user_id: ME, name: 'Plants', emoji: '🪴', budget_paise: null, is_custom: true, sort_order: 2 },
    ],
    nicknames: [],
    split_presets: [],
    notifications: [
      note(0, 'expense_added', 'Ravi added "Dinner at Toit"', '₹2,460.00 · your share ₹820.00', RAVI, { group_id: FLAT, expense_id: expenses[1].id }),
      note(1, 'comment', 'Meera commented on "Wifi"', 'The new plan starts on the 1st', MEERA, { expense_id: expenses[3].id }),
      note(15, 'settlement', 'Ravi paid you ₹20,000.00', null, RAVI, { group_id: FLAT }),
    ],
    recurring_expenses: [
      { id: id(n++), group_id: FLAT, payer_id: ME, amount: '36000.00', description: 'Rent', emoji: '🏠', category: 'Rent', split_mode: 'equal', splits: split(36000, flat), payers: null, notes: null, cadence: 'monthly', day_of_month: 31, next_run: day(-9), last_run: null, runs: 4, active: true, created_by: ME, last_error: null },
    ],
    pending_bills: [
      { id: BILL, rule_id: null, group_id: FLAT, payer_id: RAVI, amount: null, description: 'Electricity', emoji: '💡', category: 'Bills', split_mode: 'equal', splits: split(0, flat), notes: null, due_on: day(2), ask: [ME, RAVI], created_by: ME, filled_at: null, skipped_at: null },
    ],
    expense_comments: [{ id: id(n++), expense_id: expenses[3].id, author_id: MEERA, body: 'The new plan starts on the 1st', created_at: at(1) }],
    expense_history: [],
    push_subscriptions: [],
    error_reports: [],
  }
}

const state = seed()
;(globalThis as any).__mock = state
let next = 10_000
const stored = (k: string) => {
  try {
    return sessionStorage.getItem(k)
  } catch {
    return null
  }
}
let signedIn = stored('mock:signedin') === '1'
const listeners = new Set<(event: string, session: any) => void>()
const session = () => (signedIn ? { access_token: 'mock-token', refresh_token: 'mock', user: USER, expires_at: 9999999999 } : null)
const emit = (event: string) => listeners.forEach((l) => setTimeout(() => l(event, session()), 0))
const setSignedIn = (on: boolean) => {
  signedIn = on
  sessionStorage.setItem('mock:signedin', on ? '1' : '0')
  emit(on ? 'SIGNED_IN' : 'SIGNED_OUT')
}

const ok = (data: any) => ({ data, error: null })
const fail = (message: string) => ({ data: null, error: { message } })
const later = (work: () => any, writes = false) => new Promise<any>((r) => setTimeout(() => {
  if (!navigator.onLine) return r(fail('TypeError: Failed to fetch'))
  const answer = work()
  // The row is saved, and the connection drops before the answer arrives.
  const lost = writes && (globalThis as any).__loseAnswers > 0
  if (lost) (globalThis as any).__loseAnswers--
  r(lost ? fail('TypeError: Failed to fetch') : answer)
}, 15))
const cmp = (a: any, b: any) => (a < b ? -1 : a > b ? 1 : 0)

function query(table: string) {
  const filters: ((r: Row) => boolean)[] = []
  const orders: { col: string; asc: boolean }[] = []
  let mode: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select'
  let payload: any = null
  let limit = Infinity
  let single: 'single' | 'maybe' | null = null
  let returning = false

  const finish = (rows: Row[]) => {
    const copy = structuredClone(rows)
    if (single === 'single') return copy.length === 1 ? ok(copy[0]) : fail('JSON object requested, multiple (or no) rows returned')
    if (single === 'maybe') return ok(copy[0] ?? null)
    return ok(mode === 'select' || returning ? copy : null)
  }
  const run = () => {
    const rows = state[table]
    if (!rows) return fail(`relation "public.${table}" does not exist`)
    if (mode === 'insert' || mode === 'upsert') {
      const now = new Date().toISOString()
      if ([payload].flat().some((r: Row) => r.id && rows.some((x) => x.id === r.id))) {
        return { data: null, error: { code: '23505', message: `duplicate key value violates unique constraint "${table}_pkey"` } }
      }
      const made = [payload].flat().map((r: Row) => ({ id: id(next++), created_at: now, ...(table === 'settlements' && { confirmed_at: r.created_by === r.to_user ? now : null }), deleted_at: null, last_error: null, active: true, runs: 0, ...r }))
      rows.unshift(...made)
      return finish(made)
    }
    let hit = rows.filter((r) => filters.every((f) => f(r)))
    if (mode === 'delete') {
      state[table] = rows.filter((r) => !hit.includes(r))
      return finish(hit)
    }
    if (mode === 'update') {
      hit.forEach((r) => Object.assign(r, payload))
      return finish(hit)
    }
    for (const o of [...orders].reverse()) hit = [...hit].sort((a, b) => (o.asc ? 1 : -1) * cmp(a[o.col], b[o.col]))
    return finish(hit.slice(0, limit))
  }

  const write = (m: typeof mode) => (p?: any) => {
    mode = m
    payload = p
    return api
  }
  const where = (test: (value: any, wanted: any) => boolean) => (c: string, v: any) => {
    filters.push((r) => test(r[c] ?? null, v))
    return api
  }
  const api: any = {
    select() {
      if (mode !== 'select') returning = true
      return api
    },
    insert: write('insert'),
    update: write('update'),
    delete: write('delete'),
    upsert: write('upsert'),
    eq: where((a, b) => a === b),
    neq: where((a, b) => a !== b),
    gte: where((a, b) => a >= b),
    lte: where((a, b) => a <= b),
    is: where((a, b) => a === b),
    in: where((a, b) => b.includes(a)),
    not(c: string, _op: string, v: any) {
      filters.push((r) => (r[c] ?? null) !== v)
      return api
    },
    order(c: string, o: any) {
      orders.push({ col: c, asc: o?.ascending !== false })
      return api
    },
    limit(n: number) {
      limit = n
      return api
    },
    single() {
      single = 'single'
      return api
    },
    maybeSingle() {
      single = 'maybe'
      return api
    },
    then: (res: any, rej: any) => later(run, table === 'settlements' && mode === 'insert').then(res, rej),
  }
  return api
}

const sum = (rows: Row[]) => rows.reduce((t, r) => t + Math.round(Number(r.amount) * 100), 0)

/* Row versions for sync_ledger: a row gets a new one when its contents differ
   from the last look, so nothing that writes has to remember to. */
const seen = new Map<string, { json: string; v: number }>()
const version = (r: Row) => {
  const json = JSON.stringify(r)
  const was = seen.get(r.id)
  if (was?.json === json) return was.v
  const v = was ? Math.max(Date.now(), was.v + 1) : Date.parse(r.created_at)
  seen.set(r.id, { json, v })
  return v
}
/** What each sync asked for and got, for the suite to look at. */
const syncs: { since: string | null; rows: number }[] = []
;(globalThis as any).__syncs = syncs

const FUNCTIONS: Record<string, (a: Row) => any> = {
  sync_ledger: (a) => {
    const part = (rows: Row[]) => {
      const all = rows.map((r) => ({ ...r, v: version(r) }))
      const live = all.filter((r: Row) => !r.deleted_at)
      return {
        rows: a.p_since ? all.filter((r) => r.v >= Date.parse(a.p_since) - 1000) : live,
        check: [live.length, live.reduce((t, r: Row) => t + parseInt(r.id.slice(0, 8), 16) + (r.v % 1_000_000_000), 0)],
      }
    }
    const e = part(state.expenses)
    const s = part(state.settlements)
    syncs.push({ since: a.p_since, rows: e.rows.length + s.rows.length })
    return { at: new Date().toISOString(), full: !a.p_since, expenses: e.rows, settlements: s.rows, check: { expenses: e.check, settlements: s.check } }
  },
  respond_settlements: (a) => {
    const rows = state.settlements.filter((s) => a.p_ids.includes(s.id) && s.to_user === ME && !s.confirmed_at && !s.deleted_at)
    if (!rows.length) throw new Error('That payment is not waiting for you to confirm.')
    rows.forEach((s) => Object.assign(s, { [a.p_accept ? 'confirmed_at' : 'deleted_at']: new Date().toISOString() }))
    return { ok: true, answered: rows.length }
  },
  create_expense: (a) => {
    if (a.p_id && state.expenses.some((e) => e.id === a.p_id)) return a.p_id
    if (sum(a.p_splits) !== Math.round(Number(a.p_amount) * 100)) throw new Error('Splits must add up to the total')
    const row = {
      id: a.p_id ?? id(next++), group_id: a.p_group_id ?? null, payer_id: a.p_payer_id, amount: a.p_amount, description: a.p_description, emoji: a.p_emoji, category: a.p_category, split_mode: a.p_split_mode, notes: a.p_notes,
      items: a.p_items ?? null, expense_date: a.p_expense_date, created_at: new Date().toISOString(), created_by: ME, deleted_at: null, expense_splits: a.p_splits, expense_payers: a.p_payers ?? [{ user_id: a.p_payer_id, amount: a.p_amount }],
    }
    state.expenses.unshift(row)
    state.pending_bills.filter((b) => b.id === row.id).forEach((b) => (b.filled_at = row.created_at))
    return row.id
  },
  update_expense: (a) => {
    const e = state.expenses.find((x) => x.id === a.p_expense_id)
    if (!e) throw new Error('Expense not found')
    state.expense_history.unshift({ id: id(next++), expense_id: e.id, actor_id: ME, changed_at: new Date().toISOString(), changes: { amount: { from: e.amount, to: a.p_amount } } })
    Object.assign(e, { amount: a.p_amount, description: a.p_description, emoji: a.p_emoji, category: a.p_category, split_mode: a.p_split_mode, notes: a.p_notes, expense_date: a.p_expense_date, payer_id: a.p_payer_id, expense_splits: a.p_splits, expense_payers: a.p_payers ?? [{ user_id: a.p_payer_id, amount: a.p_amount }] })
    return e.id
  },
  set_expense_deleted: (a) => void Object.assign(state.expenses.find((e) => e.id === a.p_expense_id)!, { deleted_at: a.p_deleted ? new Date().toISOString() : null }),
  undo_settlement: (a) => void Object.assign(state.settlements.find((s) => s.id === a.p_settlement)!, { deleted_at: new Date().toISOString() }),
  create_group: (a) => {
    const g = { id: id(next++), name: a.p_name, emoji: a.p_emoji, group_type: a.p_group_type, simplify_debts: true, cover_path: null, whiteboard: null, settle_up_day: null, rounding: 'paise', created_by: ME, created_at: new Date().toISOString() }
    state.groups.unshift(g)
    state.group_members.push({ group_id: g.id, user_id: ME, role: 'owner', default_split_mode: null })
    return g.id
  },
  add_group_members: (a) => {
    a.p_user_ids.forEach((user_id: string) => state.group_members.push({ group_id: a.p_group_id, user_id, role: 'member', default_split_mode: null }))
    return { ok: true, added: a.p_user_ids.length }
  },
  add_friend_by_email: () => ({ ok: false, error: 'not_found' }),
  create_invite: () => ({ ok: true, token: 'mocktoken' }),
  my_profile: () => structuredClone(state.profiles.find((p) => p.id === ME)),
  skip_bill: (a) => {
    state.pending_bills.filter((b) => b.id === a.p_id).forEach((b) => (b.skipped_at = new Date().toISOString()))
    return { ok: true, skipped: true }
  },
  nudge: () => ({ ok: true }),
  mark_all_notifications_read: () => state.notifications.forEach((n) => (n.is_read = true)),
  run_due_recurring: () => ({ posted: 0, failed: 0 }),
  purge_trash: () => 0,
  run_due_settle_reminders: () => 0,
  run_due_month_summary: () => 0,
  admin_stats: () => ({
    users: 4, admins: 1, banned: 0, active_7d: 3, active_30d: 4, expenses: state.expenses.length, expenses_binned: 1, volume_paise: sum(state.expenses), groups: 2, groups_reminding: 1, settlements: 2, settled_paise: sum(state.settlements),
    errors_24h: 1, errors_total: 3, db_bytes: 14_680_064, kept_bytes: 120_000, audit_rows: 2, signups_enabled: false, invite_only: false, allowed_emails: 0, timezone: 'Asia/Kolkata', local_now: '10:00', reminders_scheduled: true, recurring_scheduled: true,
    series: Array.from({ length: 30 }, (_, i) => ({ day: day(29 - i), signups: i % 9 === 0 ? 1 : 0, expenses: (i * 7) % 5, errors: i === 28 ? 1 : 0 })),
  }),
  admin_users: (a) =>
    state.profiles
      .filter((p) => !a.p_search || (p.full_name + p.email).toLowerCase().includes(a.p_search.toLowerCase()))
      .map((p) => ({ ...p, banned: false, expenses: 5, groups: 1, last_write: at(1) })),
  admin_user_detail: (a) => ({ profile: state.profiles.find((p) => p.id === a.p_user), groups: [{ id: FLAT, emoji: '🏠', name: 'Flat 4B', members: 3 }], friends: [], expenses: [], settlements: [], errors: [] }),
  admin_lists: () => ({ banned: [], allowed: [] }),
  admin_errors: () => ({ grouped: [{ message: 'TypeError: example', n: 3, people: 1, last_at: at(0), source: 'app.js', stack: 'at example' }] }),
  admin_audit_log: () => [{ action: 'set_setting', target_email: null, actor_email: USER.email, at: at(2), detail: { signups_enabled: false } }],
  admin_set_setting: () => null,
}

const rpc = (name: string, args: Row = {}) =>
  later(() => {
    if (!FUNCTIONS[name]) return fail(`Could not find the function public.${name} in the schema cache`)
    try {
      return ok(FUNCTIONS[name](args) ?? null)
    } catch (err) {
      return fail((err as Error).message)
    }
  }, name === 'create_expense')

/** Any stored picture: one blue pixel. */
const PICTURE = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#3b82c4"/></svg>')

export function createClient() {
  const channel: any = { on: () => channel, subscribe: () => channel }
  return {
    from: query,
    rpc,
    channel: () => channel,
    removeChannel: () => Promise.resolve('ok'),
    storage: { from: () => ({ createSignedUrls: async (paths: string[]) => ok(paths.map((path) => ({ path, signedUrl: PICTURE, error: null }))), upload: async () => ok({}), remove: async () => ok([]) }) },
    auth: {
      getSession: async () => ok({ session: session() }),
      onAuthStateChange(cb: (event: string, s: any) => void) {
        listeners.add(cb)
        setTimeout(() => cb('INITIAL_SESSION', session()), 0)
        return { data: { subscription: { unsubscribe: () => listeners.delete(cb) } } }
      },
      async signInWithPassword({ email, password }: { email: string; password: string }) {
        if (email !== USER.email || password !== 'mock-password') return { data: { user: null, session: null }, error: { message: 'Invalid login credentials' } }
        setSignedIn(true)
        return ok({ user: USER, session: session() })
      },
      async signOut() {
        setSignedIn(false)
        return { error: null }
      },
      signUp: async () => ok({ user: { ...USER, id: 'new' }, session: null }),
      resend: async () => ok({}),
      resetPasswordForEmail: async () => ok({}),
      updateUser: async () => ok({ user: USER }),
    },
  }
}
