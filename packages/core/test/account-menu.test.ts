import type { AccountMenuItem, PageRoute } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'
import { bootKernel, plugin, signIn } from './helpers'

type Page = PageRoute<object>

const page = (name: string, path: string, more: Partial<Page> = {}): Page => ({
  name,
  path,
  component: () => null,
  ...more,
})

/** A shop and a school, each with pages of their own in the account. */
function site(seen: { menu?: AccountMenuItem[] } = {}) {
  const shop = plugin('shop', {
    setup(cms) {
      cms.routes.page(
        page('orders', '/account/orders', { account: { label: 'Orders', order: 20 } }),
      )
      cms.routes.page(
        page('addresses', '/account/addresses', {
          account: { label: 'Addresses', order: 30 },
          load: (context) => {
            seen.menu = context.accountMenu()
            return {}
          },
        }),
      )
      // A page of the account's that isn't in its menu, and one that is nothing of it.
      cms.routes.page(page('order', '/account/orders/:id'))
      cms.routes.page(
        page('cart', '/cart', {
          load: (context) => {
            seen.menu = context.accountMenu()
            return {}
          },
        }),
      )
    },
  })
  const school = plugin('school', {
    setup(cms) {
      cms.routes.page(
        page('courses', '/account/courses', { account: { label: 'Courses', order: 10 } }),
      )
      // No order said: after those that say one, by its label.
      cms.routes.page(page('badges', '/account/badges', { account: { label: 'Badges' } }))
      cms.routes.page(page('awards', '/account/awards', { account: { label: 'Awards' } }))
    },
  })
  return { plugins: [shop, school] }
}

const MENU = [
  { label: 'Account', href: '/account' },
  { label: 'Courses', href: '/account/courses' },
  { label: 'Orders', href: '/account/orders' },
  { label: 'Addresses', href: '/account/addresses' },
  { label: 'Awards', href: '/account/awards' },
  { label: 'Badges', href: '/account/badges' },
]
const marked = (current: string) =>
  MENU.map((item) => ({ ...item, current: item.href === current }))

describe('the account’s menu', () => {
  it('lists the pages plugins put in it, after the account itself, in their order', async () => {
    const kernel = await bootKernel(site())
    const { user } = await signIn(kernel)
    const account = await kernel.resolveAccount('/account', {}, user)
    expect(account!.props.menu).toEqual(marked('/account'))
  })

  it('is empty for someone signed out, and on the pages of signing in', async () => {
    const kernel = await bootKernel(site())
    expect((await kernel.resolveAccount('/account', {}, null))!.props.menu).toEqual([])
    const { user } = await signIn(kernel)
    for (const path of ['/account/lost-password', '/account/reset', '/account/email']) {
      expect((await kernel.resolveAccount(path, {}, user))!.props.menu, path).toEqual([])
    }
  })

  it('is handed to a plugin’s own page, with that page marked', async () => {
    const seen: { menu?: AccountMenuItem[] } = {}
    const kernel = await bootKernel(site(seen))
    await kernel.resolvePage('/account/addresses')
    expect(seen.menu).toEqual(marked('/account/addresses'))
    // A page that isn't in the menu marks none.
    await kernel.resolvePage('/cart')
    expect(seen.menu).toEqual(marked(''))
  })

  it('follows a page the site moved', async () => {
    const kernel = await bootKernel({ ...site(), routes: { 'shop.orders': '/my/orders' } })
    const { user } = await signIn(kernel)
    const menu = (await kernel.resolveAccount('/account', {}, user))!.props.menu
    expect(menu.find((item) => item.label === 'Orders')!.href).toBe('/my/orders')
  })

  it('is only the account itself on a site whose plugins add nothing', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const { user } = await signIn(kernel)
    expect((await kernel.resolveAccount('/account', {}, user))!.props.menu).toEqual([
      { label: 'Account', href: '/account', current: true },
    ])
  })

  it.each<[string, Page['account'], string, RegExp]>([
    [
      'a page whose address has parts to fill in',
      { label: 'Order' },
      '/account/orders/:id',
      /has parts to fill in/,
    ],
    ['an empty label', { label: ' ' }, '/account/x', /needs a label/],
    ['a label of several lines', { label: 'Or\nders' }, '/account/x', /needs a label/],
    ['a label too long to be one', { label: 'x'.repeat(61) }, '/account/x', /needs a label/],
    ['a label that isn’t text', { label: 5 as never }, '/account/x', /needs a label/],
    [
      'an order that isn’t a number',
      { label: 'Orders', order: Number.NaN },
      '/account/x',
      /isn't a number/,
    ],
    [
      'an order given as text',
      { label: 'Orders', order: '1' as never },
      '/account/x',
      /isn't a number/,
    ],
  ])('refuses %s', async (_, account, path, why) => {
    const broken = plugin('shop', {
      setup(cms) {
        cms.routes.page(page('x', path, { account }))
      },
    })
    // The plugin doesn't load, and says why.
    await expect(bootKernel({ plugins: [broken] })).rejects.toThrow(why)
  })
})
