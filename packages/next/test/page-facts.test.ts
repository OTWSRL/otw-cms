import { beforeEach, describe, expect, it } from 'vitest'
import {
  expectPageFacts,
  pageFactsWanted,
  publishPageFacts,
  takePageFacts,
} from '../src/page-facts'

beforeEach(() => {
  delete (globalThis as { __cmsPageFacts?: unknown }).__cmsPageFacts
})

describe('a page’s facts, for the proxy that asked for the page', () => {
  it('are kept under the id the proxy gave, once, and under no other', () => {
    expect(pageFactsWanted()).toBe(false)
    expectPageFacts('abc')
    expect(pageFactsWanted()).toBe(true)
    publishPageFacts('abc', { tags: ['entry:1'], personal: false })
    // An id nobody registered: a visitor sending the header fills nothing.
    publishPageFacts('forged', { tags: ['x'], personal: true })
    expect(takePageFacts('forged')).toBeUndefined()
    expect(takePageFacts('abc')).toEqual({ tags: ['entry:1'], personal: false })
    expect(takePageFacts('abc')).toBeUndefined()
    expect(pageFactsWanted()).toBe(false)
  })

  it('are none for a page that rendered elsewhere or said nothing', () => {
    expectPageFacts('abc')
    expect(takePageFacts('abc')).toBeUndefined()
    expect(pageFactsWanted()).toBe(false)
  })
})
