import type { Person, PersonalDataGroup, PrivacyApi } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'
import type { Kernel } from '../src/kernel'
import { MAX_PAGES, type PersonalExport } from '../src/privacy'
import { bootKernel, formPost, ORIGIN, plugin, redirectOf, signIn } from './helpers'

declare module '@otwdesign/sdk' {
  interface UserMeta {
    'shop.phone': string
  }
  interface Capabilities {
    'shop.export': true
  }
}

interface ShopOptions {
  /** How many orders the address has. */
  orders?: number
  /** What the shop's exporter does instead. */
  exporter?: (person: Person, page: number) => unknown
  eraser?: (person: Person, page: number) => unknown
  extra?: (privacy: PrivacyApi) => void
}

const PER_PAGE = 2

/** A shop that keeps orders by email address, two to a page, and erases all but the last. */
function shop(options: ShopOptions = {}) {
  const seen: string[] = []
  const orders = Array.from({ length: options.orders ?? 0 }, (_, n) => `Order #${n + 1}`)
  const definition = plugin('shop', {
    setup(cms) {
      cms.users.meta('shop.phone', { label: 'Phone', type: 'string' })
      cms.privacy.exporter('orders', {
        label: 'Shop',
        async export(person, page) {
          seen.push(`export ${person.email} ${person.user ? 'account' : 'guest'} ${page}`)
          if (options.exporter) return options.exporter(person, page) as never
          const mine = orders.slice((page - 1) * PER_PAGE, page * PER_PAGE)
          return {
            groups: mine.length
              ? [
                  {
                    label: 'Orders',
                    items: mine.map((label) => ({
                      label,
                      fields: [{ name: 'Sent to', value: person.email }],
                    })),
                  },
                ]
              : [],
            done: page * PER_PAGE >= orders.length,
          }
        },
      })
      cms.privacy.eraser('orders', {
        label: 'Shop',
        async erase(person, page) {
          seen.push(`erase ${person.email} ${page}`)
          if (options.eraser) return options.eraser(person, page) as never
          const done = page * PER_PAGE >= orders.length
          const here = Math.max(0, Math.min(PER_PAGE, orders.length - (page - 1) * PER_PAGE))
          // The newest order is kept for the accounts.
          return done && orders.length > 0
            ? { removed: here - 1, retained: 1, messages: ['Orders are kept for a year.'], done }
            : { removed: here, retained: 0, done }
        },
      })
      options.extra?.(cms.privacy)
    },
  })
  return { definition, seen }
}

const post = (kernel: Kernel, name: string, fields: Record<string, string>, cookie: string) =>
  kernel.handleApi(
    formPost(kernel.actionUrl('core', name), fields, {
      cookie,
      referer: `${ORIGIN}/admin/users/personal-data`,
    }),
  )

async function exported(kernel: Kernel, email: string, cookie: string) {
  const response = await post(kernel, 'personal-data-export', { email }, cookie)
  expect(response.status).toBe(200)
  return (await response.json()) as PersonalExport
}

const erase = async (kernel: Kernel, fields: Record<string, string>, cookie: string) =>
  redirectOf(kernel, await post(kernel, 'personal-data-erase', fields, cookie))

describe('exporting a person’s data', () => {
  it('is a file of the account, its fields and uploads, and each plugin’s part', async () => {
    const { definition } = shop({ orders: 3 })
    const kernel = await bootKernel({ plugins: [definition] })
    const admin = await signIn(kernel)
    const ann = await kernel.auth.createUser({
      email: 'ann@example.com',
      name: 'Ann Rossi',
      role: 'author',
      password: 'a long enough password',
    })
    await kernel.users.updateMeta(ann.id, { 'shop.phone': '+39 02 1234' })
    await kernel.media.upload(
      { name: 'notes.txt', data: new TextEncoder().encode('notes') },
      { by: ann.id },
    )
    const response = await post(
      kernel,
      'personal-data-export',
      { email: ' Ann@Example.com ' },
      admin.cookie,
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(response.headers.get('content-disposition')).toMatch(
      /^attachment; filename="personal-data-\d{4}-\d{2}-\d{2}\.json"$/,
    )
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    const file = (await response.json()) as PersonalExport
    expect(file).toMatchObject({ email: 'ann@example.com', account: true, failed: [] })
    expect(file.parts.map((part) => [part.id, part.label])).toEqual([
      ['core.account', 'Account'],
      ['shop.orders', 'Shop'],
    ])
    const [account, orders] = file.parts
    // Three orders came two to a page: one group in the file.
    expect(orders!.groups).toEqual([
      {
        label: 'Orders',
        items: [1, 2, 3].map((n) => ({
          label: `Order #${n}`,
          fields: [{ name: 'Sent to', value: 'ann@example.com' }],
        })),
      },
    ])
    const groups = Object.fromEntries(account!.groups.map((group) => [group.label, group.items]))
    expect(groups.Account![0]!.fields).toMatchObject([
      { name: 'Email address', value: 'ann@example.com' },
      { name: 'Name', value: 'Ann Rossi' },
      { name: 'Role', value: 'Author' },
      { name: 'Registered' },
      { name: 'Email address confirmed', value: 'No' },
    ])
    expect(groups['Profile fields']![0]!.fields).toEqual([{ name: 'Phone', value: '+39 02 1234' }])
    expect(groups['Uploaded files']).toMatchObject([
      { label: 'notes', fields: [{ name: 'Address' }, { name: 'Type', value: 'text/plain' }] },
    ])
    // Nothing of how they sign in.
    expect(JSON.stringify(file)).not.toMatch(/password|hash|session/i)
  })

  it('asks plugins about someone without an account too, and has no account part for them', async () => {
    const { definition, seen } = shop({ orders: 1 })
    const kernel = await bootKernel({ plugins: [definition] })
    const admin = await signIn(kernel)
    const file = await exported(kernel, 'guest@example.com', admin.cookie)
    expect(file.account).toBe(false)
    expect(file.parts.map((part) => part.id)).toEqual(['shop.orders'])
    expect(seen).toEqual(['export guest@example.com guest 1'])
  })

  it('names a part that fails, and exports the rest', async () => {
    const { definition } = shop({
      exporter: () => {
        throw new Error('the orders table is gone')
      },
    })
    const kernel = await bootKernel({ plugins: [definition] })
    const admin = await signIn(kernel)
    const file = await exported(kernel, admin.user.email, admin.cookie)
    expect(file.failed).toEqual([{ id: 'shop.orders', label: 'Shop' }])
    expect(file.parts.map((part) => part.id)).toEqual(['core.account'])
  })

  it('stops a part that never says it’s done', async () => {
    let asked = 0
    const { definition } = shop({
      exporter: () => {
        asked++
        return { groups: [], done: false }
      },
    })
    const kernel = await bootKernel({ plugins: [definition] })
    const admin = await signIn(kernel)
    const file = await exported(kernel, 'guest@example.com', admin.cookie)
    expect(asked).toBe(MAX_PAGES)
    expect(file.failed).toEqual([{ id: 'shop.orders', label: 'Shop' }])
  })

  it('keeps what a part hands back to labelled groups of text', async () => {
    const groups = [
      { label: 'Orders', items: [{ fields: [{ name: 'Total', value: 12.5 }, { name: 7 }, null] }] },
      { label: 'Empty', items: [{ fields: [] }, null, { label: 'x' }] },
      { items: [{ fields: [{ name: 'a', value: 'b' }] }] },
      null,
      'orders',
    ] as unknown as PersonalDataGroup[]
    const { definition } = shop({ exporter: () => ({ groups }) })
    const kernel = await bootKernel({ plugins: [definition] })
    const admin = await signIn(kernel)
    const file = await exported(kernel, 'guest@example.com', admin.cookie)
    expect(file.parts).toEqual([
      {
        id: 'shop.orders',
        label: 'Shop',
        groups: [{ label: 'Orders', items: [{ fields: [{ name: 'Total', value: '12.5' }] }] }],
      },
    ])
  })

  it('is for those who may: not a manager of users, nobody signed out, and a real address', async () => {
    const { definition, seen } = shop({ orders: 1 })
    const managers = plugin('managers', {
      setup(cms) {
        cms.auth.grant('editor', ['core.manage_users'])
      },
    })
    const kernel = await bootKernel({ plugins: [definition, managers] })
    const admin = await signIn(kernel)
    const editor = await signIn(kernel, 'editor')
    const fields = { email: 'guest@example.com' }
    expect((await post(kernel, 'personal-data-export', fields, editor.cookie)).status).toBe(403)
    expect((await post(kernel, 'personal-data-export', fields, '')).status).toBe(303)
    expect(
      (await post(kernel, 'personal-data-erase', { ...fields, confirm: 'yes' }, editor.cookie))
        .status,
    ).toBe(403)
    expect(seen).toEqual([])
    for (const email of ['', 'not an address', `${'a'.repeat(250)}@example.com`]) {
      const refused = redirectOf(
        kernel,
        await post(kernel, 'personal-data-export', { email }, admin.cookie),
      )
      expect(refused.flash).toMatchObject({ kind: 'error' })
    }
    expect(seen).toEqual([])
    expect(JSON.stringify(kernel.adminMenu(editor.user))).not.toContain('Personal Data')
    expect(JSON.stringify(kernel.adminMenu(admin.user))).toContain('Personal Data')
  })
})

describe('erasing a person’s data', () => {
  it('asks every eraser, page by page, and says what went and what was kept', async () => {
    const { definition, seen } = shop({ orders: 5 })
    const kernel = await bootKernel({ plugins: [definition] })
    const admin = await signIn(kernel)
    const done = await erase(kernel, { email: 'Guest@Example.com', confirm: 'yes' }, admin.cookie)
    expect(done.path).toBe('/admin/users/personal-data')
    expect(done.flash).toEqual({
      kind: 'notice',
      message:
        'Erased 4 items about guest@example.com. 1 item was kept. Orders are kept for a year.',
    })
    expect(seen).toEqual([
      'erase guest@example.com 1',
      'erase guest@example.com 2',
      'erase guest@example.com 3',
    ])
  })

  it('needs the box ticked, and erases nothing without it', async () => {
    const { definition, seen } = shop({ orders: 1 })
    const kernel = await bootKernel({ plugins: [definition] })
    const admin = await signIn(kernel)
    const refused = await erase(kernel, { email: 'guest@example.com' }, admin.cookie)
    expect(refused.flash).toMatchObject({ kind: 'error' })
    expect(seen).toEqual([])
  })

  it('leaves the account unless asked, and says so', async () => {
    const { definition } = shop()
    const kernel = await bootKernel({ plugins: [definition] })
    const admin = await signIn(kernel)
    const ann = await signIn(kernel, 'customer')
    const done = await erase(kernel, { email: ann.user.email, confirm: 'yes' }, admin.cookie)
    expect(done.flash!.message).toContain('Their account is still there: delete it from Users.')
    expect(await kernel.users.get(ann.user.id)).not.toBeNull()
  })

  it('deletes the account too when asked, after the erasers have had it', async () => {
    const withAccount: boolean[] = []
    const { definition } = shop({
      eraser: (person) => {
        withAccount.push(person.user !== null)
        return { removed: 1, retained: 0, done: true }
      },
    })
    const kernel = await bootKernel({ plugins: [definition] })
    const admin = await signIn(kernel)
    const ann = await signIn(kernel, 'customer')
    const done = await erase(
      kernel,
      { email: ann.user.email, confirm: 'yes', account: 'delete' },
      admin.cookie,
    )
    expect(done.flash!.message).toBe(
      `Erased 1 item about ${ann.user.email}. Their account was deleted.`,
    )
    expect(withAccount).toEqual([true])
    expect(await kernel.users.get(ann.user.id)).toBeNull()
  })

  it('refuses one’s own account before erasing anything', async () => {
    const { definition, seen } = shop({ orders: 1 })
    const kernel = await bootKernel({ plugins: [definition] })
    const admin = await signIn(kernel)
    const refused = await erase(
      kernel,
      { email: admin.user.email, confirm: 'yes', account: 'delete' },
      admin.cookie,
    )
    expect(refused.flash).toEqual({ kind: 'error', message: 'You can’t delete your own account.' })
    expect(seen).toEqual([])
    expect(await kernel.users.get(admin.user.id)).not.toBeNull()
  })

  it('names an eraser that fails, counts what the others did, and still says what is kept', async () => {
    const { definition } = shop({
      orders: 2,
      extra: (privacy) =>
        privacy.eraser('reviews', {
          label: 'Reviews',
          erase: async () => {
            throw new Error('no such table')
          },
        }),
    })
    const kernel = await bootKernel({ plugins: [definition] })
    const admin = await signIn(kernel)
    const done = await erase(kernel, { email: 'guest@example.com', confirm: 'yes' }, admin.cookie)
    expect(done.flash!.message).toBe(
      'Erased 1 item about guest@example.com. 1 item was kept. Orders are kept for a year. ' +
        'These could not be erased, and may still hold their data: Reviews. See the server log.',
    )
  })

  it('takes only whole, positive counts from an eraser', async () => {
    const { definition } = shop({
      eraser: () => ({ removed: -4, retained: 'many', messages: 'kept', done: true }),
    })
    const kernel = await bootKernel({ plugins: [definition] })
    const admin = await signIn(kernel)
    const done = await erase(kernel, { email: 'guest@example.com', confirm: 'yes' }, admin.cookie)
    expect(done.flash!.message).toBe('Erased 0 items about guest@example.com.')
  })
})

describe('registering exporters and erasers', () => {
  const boot = (extra: (privacy: PrivacyApi) => void) =>
    bootKernel({ plugins: [shop({ extra }).definition] })

  it('names each under its plugin, once', async () => {
    const kernel = await boot((privacy) =>
      privacy.exporter('reviews', {
        label: 'Reviews',
        export: async () => ({ groups: [], done: true }),
      }),
    )
    expect(kernel.privacy.parts()).toEqual({
      exporters: [
        { id: 'core.account', label: 'Account' },
        { id: 'shop.orders', label: 'Shop' },
        { id: 'shop.reviews', label: 'Reviews' },
      ],
      erasers: [{ id: 'shop.orders', label: 'Shop' }],
    })
    const again = { label: 'Shop', export: async () => ({ groups: [], done: true }) }
    await expect(boot((privacy) => privacy.exporter('orders', again))).rejects.toThrow(
      /already registered/,
    )
  })

  it('refuses a name that isn’t one, a missing label and a missing function', async () => {
    const part = { label: 'Shop', export: async () => ({ groups: [], done: true }) }
    for (const name of ['', 'Orders', 'shop.orders', 'a b', 7 as never]) {
      await expect(boot((privacy) => privacy.exporter(name, part))).rejects.toThrow(/needs a name/)
    }
    await expect(boot((privacy) => privacy.exporter('x', { ...part, label: ' ' }))).rejects.toThrow(
      /needs a label/,
    )
    await expect(
      boot((privacy) => privacy.eraser('x', { label: 'Shop' } as never)),
    ).rejects.toThrow(/needs erase\(\)/)
  })

  it('takes them in setup only', async () => {
    let late!: PrivacyApi
    await bootKernel({
      plugins: [
        plugin('late', {
          setup(cms) {
            late = cms.privacy
          },
        }),
      ],
    })
    expect(() =>
      late.exporter('x', { label: 'X', export: async () => ({ groups: [], done: true }) }),
    ).toThrow()
  })
})
