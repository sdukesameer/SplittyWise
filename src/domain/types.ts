// Rows as Supabase returns them. Money columns are numeric in Postgres and
// arrive as strings ("450.00"); everything the app adds up is converted to
// integer paise first (see money.ts), never summed as floats.

export type Uuid = string
export type IsoDate = string // 'YYYY-MM-DD'
export type Paise = number // integer

export type SplitMode = 'equal' | 'exact' | 'percent' | 'shares' | 'adjust'
export type Cadence = 'weekly' | 'monthly' | 'yearly'
export type Rounding = 'paise' | 'rupee'

/** Which kinds of notification a person wants; absent means on. */
export type NotifyPrefs = Partial<Record<string, boolean>>

/** How often a person is emailed. */
export type EmailCadence = 'off' | 'instant' | 'daily' | 'weekly' | 'monthly'

export interface Profile {
  id: Uuid
  email: string
  full_name: string
  avatar_emoji: string | null
  avatar_path: string | null
  upi_id: string | null
  notify_prefs?: NotifyPrefs
  ui_prefs?: Record<string, unknown>
  email_notify?: boolean
  email_cadence?: EmailCadence
  email_hour?: number
  is_admin?: boolean
}

export interface Friendship {
  user_a: Uuid
  user_b: Uuid
}

export interface Group {
  id: Uuid
  name: string
  group_type: string | null
  emoji: string | null
  simplify_debts: boolean
  cover_path: string | null
  rounding: Rounding
  whiteboard: string | null
  settle_up_day: number | null
  created_by: Uuid
  created_at?: string
}

export interface GroupMember {
  group_id: Uuid
  user_id: Uuid
  role: 'owner' | 'member'
  default_split_mode: SplitMode | null
}

export interface ShareRow {
  user_id: Uuid
  amount: string
}

export interface Item {
  name: string
  qty: number
  totalPaise: Paise
  kind: 'item' | 'fee'
  who: Uuid[]
}

export interface Expense {
  id: Uuid
  group_id: Uuid | null
  payer_id: Uuid
  amount: string
  description: string
  emoji: string | null
  category: string | null
  split_mode: SplitMode
  expense_date: IsoDate
  notes: string | null
  items?: Item[] | null
  created_by: Uuid
  created_at: string
  updated_at?: string
  deleted_at?: string | null
  expense_splits: ShareRow[]
  expense_payers?: ShareRow[]
  /** Server version, compared by applySync. */
  v?: number
  /** Queued on this device while offline, not yet on the server. */
  pending?: boolean
  /** The waiting bill this queued one answers. */
  fills?: Uuid
}

export interface Settlement {
  id: Uuid
  group_id: Uuid | null
  from_user: Uuid
  to_user: Uuid
  amount: string
  note: string | null
  settled_on: IsoDate
  created_by: Uuid
  created_at: string
  /** When the receiver agreed they got it; null while waiting. Missing on copies saved before this existed. */
  confirmed_at?: string | null
  deleted_at?: string | null
  /** Server version, compared by applySync. */
  v?: number
  pending?: boolean
}

export interface RecurringRule {
  id: Uuid
  group_id: Uuid | null
  payer_id: Uuid
  /** Null when it was never known: see `ask`. */
  amount: string | null
  description: string
  emoji: string | null
  category: string | null
  split_mode: SplitMode
  splits: ShareRow[]
  payers: ShareRow[] | null
  notes: string | null
  cadence: Cadence
  day_of_month: number | null
  next_run: IsoDate
  last_run: IsoDate | null
  runs: number
  active: boolean
  created_by: Uuid
  last_error: string | null
  /** The amount changes each time: these people are asked for it. */
  ask?: Uuid[] | null
}

/** One occurrence of such a rule, waiting for its amount. Its id becomes the expense's. */
export interface Bill {
  id: Uuid
  rule_id: Uuid | null
  group_id: Uuid | null
  payer_id: Uuid | null
  /** Last time's, kept only for its proportions. */
  amount: string | null
  description: string
  emoji: string
  category: string
  split_mode: SplitMode
  splits: ShareRow[]
  notes: string | null
  due_on: IsoDate
  ask: Uuid[]
  created_by: Uuid
}

export interface UserCategory {
  id: Uuid
  user_id: Uuid
  name: string
  emoji: string
  budget_paise: Paise | null
  is_custom: boolean
  sort_order: number
}

export interface Nickname {
  user_id: Uuid
  other_id: Uuid
  nickname: string
}

export interface SplitPreset {
  id: Uuid
  user_id: Uuid
  group_id: Uuid | null
  name: string
  mode: SplitMode
  config: Record<string, Record<Uuid, number | boolean>>
}

export interface Notification {
  id: Uuid
  user_id: Uuid
  actor_id: Uuid | null
  type: string
  title: string
  body: string | null
  group_id: Uuid | null
  expense_id: Uuid | null
  bill_id?: Uuid | null
  is_read: boolean
  created_at: string
}

/**
 * Everything one signed-in person can see, loaded together. Balances are
 * never stored: every figure on screen is derived from this.
 */
export interface Ledger {
  me: Uuid
  people: Record<Uuid, Profile>
  friendIds: Uuid[]
  groups: Record<Uuid, Group>
  /** group id -> member ids */
  members: Record<Uuid, Uuid[]>
  memberRows: GroupMember[]
  expenses: Expense[]
  settlements: Settlement[]
  categories: UserCategory[]
  nicknames: Record<Uuid, string>
  presets: SplitPreset[]
  /** Server time of the last sync, the starting point of the next one. */
  syncedAt?: string
}
