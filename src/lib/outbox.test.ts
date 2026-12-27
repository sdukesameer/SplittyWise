import { describe, expect, it } from 'vitest'
import { queuedBy } from './outbox'
import type { Expense } from '@/domain/types'

const by = (created_by: string) => ({ created_by }) as Expense

describe('whose offline entries these are', () => {
  it('leaves out what somebody else queued on the same phone', () => {
    expect(queuedBy({ args: {}, optimistic: by('asha') }, 'asha')).toBe(true)
    expect(queuedBy({ args: {}, optimistic: by('asha') }, 'ravi')).toBe(false)
    expect(queuedBy({ args: { created_by: 'asha' }, optimistic: null }, 'ravi')).toBe(false)
  })
  it('still sends an entry that names nobody', () => {
    expect(queuedBy({ args: {}, optimistic: null }, 'asha')).toBe(true)
  })
})
