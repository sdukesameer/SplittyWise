import { describe, expect, it } from 'vitest'
import { alreadySaved, idKeeper, newId, refused } from './once'

describe('sending something once', () => {
  it('makes real, different ids', () => {
    expect(newId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(newId()).not.toBe(newId())
  })
  it('keeps the id for a repeat, and changes it with the values', () => {
    const idFor = idKeeper()
    const first = idFor({ amount: '40' })
    expect(idFor({ amount: '40' })).toBe(first)
    expect(idFor({ amount: '50' })).not.toBe(first)
  })
  it('knows a payment that already arrived', () => {
    expect(alreadySaved({ code: '23505', message: 'duplicate key value violates unique constraint "settlements_pkey"' })).toBe(true)
    expect(alreadySaved({ code: '23505', message: 'violates unique constraint "other_key"' })).toBe(false)
    expect(alreadySaved(null)).toBe(false)
  })
  it('gives up only on what the database refused', () => {
    for (const code of ['P0001', '42501', '23514', '22P02']) expect(refused({ code })).toBe(true)
    for (const e of [{ code: '57014' }, { code: 'PGRST301' }, { code: '' }, { message: 'upstream request timeout' }]) expect(refused(e)).toBe(false)
  })
})
