import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const registry = vi.hoisted(() => ({
  siteTemplatesIfAny: vi.fn(async (): Promise<object | undefined> => undefined),
}))
vi.mock('../src/site-registry', () => registry)

declare module '@otwdesign/sdk' {
  interface Parts {
    'shop.product.price': { amount: string }
  }
}

const { Part } = await import('../src/part')

const price = () =>
  Part({
    name: 'shop.product.price',
    props: { amount: '€12.50' },
    fallback: ({ amount }) => <span>{amount}</span>,
  })

describe('a part of a plugin’s page', () => {
  it('is the plugin’s own unless the site gives one for it', async () => {
    expect(renderToStaticMarkup((await price()) as ReactElement)).toBe('<span>€12.50</span>')
    registry.siteTemplatesIfAny.mockResolvedValue({
      parts: { 'shop.product.price': ({ amount }: { amount: string }) => <b>Only {amount}</b> },
    })
    expect(renderToStaticMarkup((await price()) as ReactElement)).toBe('<b>Only €12.50</b>')
    // A site with other parts of its own leaves this one the plugin's.
    registry.siteTemplatesIfAny.mockResolvedValue({ parts: { 'shop.cart.totals': () => 'totals' } })
    expect(renderToStaticMarkup((await price()) as ReactElement)).toBe('<span>€12.50</span>')
  })
})
