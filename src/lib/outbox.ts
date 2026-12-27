/* ---------------------------------------------------------------------------
   Offline writes — an outbox in IndexedDB

   The moment you most need to add an expense is standing in a restaurant on
   bad mobile data. A write that cannot reach Supabase is held here and shown
   in the ledger straight away, marked as waiting, so balances are right at
   once and the row does not vanish on reload. It is sent when the connection
   returns.

   Same database, store and entry shape as the vanilla app, so anything queued
   on a phone before the upgrade is still sent afterwards.
   --------------------------------------------------------------------------- */

import type { Expense, Settlement } from '@/domain/types'

const DB_NAME = 'splittywise'
const STORE = 'outbox'
const CACHE = 'ledger'
const VERSION = 2

export type OutboxKind = 'create_expense' | 'settlement'

export interface OutboxEntry {
  id: string
  kind: OutboxKind
  /** Exactly what the online path would have sent. */
  args: Record<string, unknown>
  /** A row shaped like the real one, for immediate display. */
  optimistic: Expense | Settlement | null
  queuedAt: string
}

let dbPromise: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (!('indexedDB' in globalThis)) return reject(new Error('No IndexedDB'))
    const req = indexedDB.open(DB_NAME, VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' })
      if (!db.objectStoreNames.contains(CACHE)) db.createObjectStore(CACHE, { keyPath: 'userId' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  }).catch((e) => {
    dbPromise = null
    throw e
  })
  return dbPromise
}

async function run<T>(mode: IDBTransactionMode, store: string, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open()
  return new Promise<T | undefined>((resolve, reject) => {
    const t = db.transaction(store, mode)
    const req = fn(t.objectStore(store))
    t.oncomplete = () => resolve(req ? req.result : undefined)
    t.onerror = () => reject(t.error)
  })
}

const localId = () => 'local-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)

export async function queue(kind: OutboxKind, args: Record<string, unknown>, optimistic: Expense | Settlement | null) {
  const entry: OutboxEntry = { id: localId(), kind, args, optimistic, queuedAt: new Date().toISOString() }
  if (entry.optimistic) entry.optimistic = { ...entry.optimistic, id: entry.id, pending: true }
  await run('readwrite', STORE, (s) => {
    s.put(entry)
  })
  return entry
}

/** Whether `me` queued this. An entry from before rows named their author counts as yours. */
export function queuedBy(entry: Pick<OutboxEntry, 'args' | 'optimistic'>, me: string): boolean {
  const author = entry.optimistic?.created_by ?? entry.args.created_by
  return !author || author === me
}

/** What `me` has waiting. Somebody else who used this phone may have entries
 *  here too: those stay until they sign in again, neither shown nor sent. */
export async function queued(me: string): Promise<OutboxEntry[]> {
  try {
    const rows = ((await run('readonly', STORE, (s) => s.getAll())) ?? []) as OutboxEntry[]
    return rows.filter((r) => queuedBy(r, me)).sort((a, b) => (a.queuedAt < b.queuedAt ? -1 : 1))
  } catch {
    return []
  }
}

/** The id the row has on the server, once it arrives. */
export const serverId = (entry: Pick<OutboxEntry, 'args'>) => (entry.args.p_id ?? entry.args.id) as string | undefined

export async function dequeue(id: string) {
  await run('readwrite', STORE, (s) => {
    s.delete(id)
  })
}

/* ---- a cached ledger, so the app opens with numbers on bad signal ---- */

/** Older than this, a cached ledger is thrown away: week-old balances are worse than a spinner. */
const CACHE_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000

/** A sync may start from an older copy (maxAge Infinity): it is checked against the server first. */
export async function readCachedLedger<T>(userId: string, maxAge = CACHE_MAX_AGE_MS): Promise<T | null> {
  try {
    const row = (await run('readonly', CACHE, (s) => s.get(userId))) as { savedAt: number; ledger: T } | undefined
    if (!row || Date.now() - row.savedAt > maxAge) return null
    return row.ledger
  } catch {
    return null
  }
}

export async function writeCachedLedger(userId: string, ledger: unknown) {
  try {
    await run('readwrite', CACHE, (s) => {
      s.put({ userId, savedAt: Date.now(), ledger })
    })
  } catch {
    /* private mode, quota: the cache is a nicety */
  }
}
