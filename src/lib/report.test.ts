import { describe, expect, it, vi } from 'vitest'

vi.mock('./supabase', () => ({ supabase: {} }))
vi.mock('./toast', () => ({ toast: () => undefined }))
const { isOurs, isConnection } = await import('./report')

const ORIGIN = 'https://splittywise.netlify.app'

describe('which errors are ours', () => {
  it('not one the browser hides, as it only hides other sites’ scripts', () => {
    expect(isOurs('Script error.', '', '', ORIGIN)).toBe(false)
    expect(isOurs('Script error', null, '', ORIGIN)).toBe(false)
  })
  it('not an extension, nor the badge Netlify adds to the page', () => {
    expect(isOurs('x', 'safari-web-extension://a/b.js', '', ORIGIN)).toBe(false)
    expect(isOurs('x', ORIGIN + '/.netlify/scripts/hud', '', ORIGIN)).toBe(false)
    expect(isOurs('x', null, 'at f (' + ORIGIN + '/.netlify/scripts/hud:1:2)', ORIGIN)).toBe(false)
  })
  it('anything from our own files, or that we cannot place', () => {
    expect(isOurs('boom', ORIGIN + '/assets/index-a.js', '', ORIGIN)).toBe(true)
    expect(isOurs('boom', null, 'at f (' + ORIGIN + '/assets/index-a.js:1:2)', ORIGIN)).toBe(true)
    expect(isOurs('boom', null, '', ORIGIN)).toBe(true)
  })
})

it('a dropped connection is not a fault, in any browser’s words', () => {
  for (const m of ['Load failed', 'TypeError: Load failed', 'Failed to fetch', 'The network connection was lost.', 'NetworkError when attempting to fetch resource.']) expect(isConnection(m)).toBe(true)
  expect(isConnection('Cannot read properties of undefined')).toBe(false)
})
