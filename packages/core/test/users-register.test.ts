import type { OutgoingMail, UsersApi } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'
import { bootKernel, ORIGIN, plugin } from './helpers'

/** A site with a shop that keeps the `cms.users` it was handed, and a mailbox to read. */
async function site(options: { open?: boolean; mail?: boolean } = {}) {
  const inbox: OutgoingMail[] = []
  let users: UsersApi | undefined
  const shop = plugin('shop', {
    setup(cms) {
      users = cms.users
      if (options.mail !== false) {
        cms.mail.transport({ send: async (message) => void inbox.push(message) })
      }
    },
  })
  const kernel = await bootKernel({
    plugins: [shop],
    settings: { 'users.can_register': options.open ?? true, 'site.title': 'Shop' },
  })
  return { kernel, inbox, users: users! }
}

describe('cms.users.register()', () => {
  it('signs someone up as the site’s form does: an account, a link, nobody signed in', async () => {
    const { kernel, inbox, users } = await site()
    expect(users.canRegister()).toBe(true)
    expect(await users.register({ email: ' Cleo@Example.com ', name: 'Cleo' }, ORIGIN)).toBe(true)
    expect(inbox).toHaveLength(1)
    expect(inbox[0]).toMatchObject({
      to: ['cleo@example.com'],
      subject: '[Shop] Set your password',
    })
    expect(inbox[0]!.text).toContain(`${ORIGIN}/account/reset?token=`)
    const made = await users.findByEmail('CLEO@example.com')
    expect(made).toMatchObject({ email: 'cleo@example.com', name: 'Cleo', role: 'customer' })
    // The address isn't proved until its link is used, and there's no password to sign in with.
    expect(await users.isVerified(made!.id)).toBe(false)
    await expect(kernel.auth.signIn('cleo@example.com', '')).rejects.toThrow()
  })

  it('answers the same for an address that has an account, and changes nothing', async () => {
    const { kernel, inbox, users } = await site()
    const ada = await kernel.auth.createUser({
      email: 'ada@example.com',
      name: 'Ada',
      role: 'administrator',
      password: 'a long enough password',
    })
    expect(await users.register({ email: 'ada@example.com', name: 'Mallory' }, ORIGIN)).toBe(true)
    expect(inbox.at(-1)).toMatchObject({
      to: ['ada@example.com'],
      subject: '[Shop] You already have an account',
    })
    expect(await users.findByEmail('ada@example.com')).toMatchObject({
      id: ada.id,
      name: 'Ada',
      role: 'administrator',
    })
    await kernel.auth.signIn('ada@example.com', 'a long enough password')
  })

  it.each([
    ['sign-ups are closed', { open: false }],
    ['the site can’t send email', { mail: false }],
  ])('sends nothing and makes nothing when %s', async (_, options) => {
    const { inbox, users } = await site(options)
    expect(users.canRegister()).toBe(false)
    expect(await users.register({ email: 'cleo@example.com' }, ORIGIN)).toBe(false)
    expect(inbox).toEqual([])
    expect(await users.findByEmail('cleo@example.com')).toBeNull()
  })

  it.each<[unknown]>([
    ['nope'],
    [''],
    ['a@b'],
    [`${'x'.repeat(250)}@example.com`],
    ['cleo@example.com\nBcc: mallory@example.com'],
    [null],
    [{ toString: (): string => 'cleo@example.com' }],
  ])('sends nothing for the address %j', async (email) => {
    const { inbox, users } = await site()
    expect(await users.register({ email: email as never }, ORIGIN)).toBe(false)
    expect(await users.register(null as never, ORIGIN)).toBe(false)
    expect(inbox).toEqual([])
  })

  it('writes its link only to an address of the web', async () => {
    const { inbox, users } = await site()
    for (const origin of [
      'javascript:alert(1)',
      'ftp://shop.example',
      '',
      'shop.example',
      null,
      5,
    ]) {
      expect(await users.register({ email: 'cleo@example.com' }, origin as never)).toBe(false)
    }
    expect(inbox).toEqual([])
    // A path or a query given with it is left off: the link is the account's own page.
    expect(
      await users.register({ email: 'cleo@example.com' }, 'https://shop.example/evil?x=1#y'),
    ).toBe(true)
    expect(inbox[0]!.text).toContain('https://shop.example/account/reset?token=')
    expect(inbox[0]!.text).not.toContain('evil')
  })
})

describe('cms.users.findByEmail()', () => {
  it('finds an account by its address in any case, and nothing by anything else', async () => {
    const { kernel, users } = await site()
    const ada = await kernel.auth.createUser({
      email: 'ada@example.com',
      role: 'administrator',
      password: 'a long enough password',
    })
    expect((await users.findByEmail(' ADA@Example.com '))?.id).toBe(ada.id)
    for (const other of [
      'ad@example.com',
      'ada@example.co',
      '%',
      'ada@example.com%',
      '',
      null,
      5,
      {},
    ]) {
      expect(await users.findByEmail(other as never)).toBeNull()
    }
    // What it gives is what `get()` gives: no password, no sessions.
    expect(Object.keys((await users.findByEmail('ada@example.com'))!).sort()).toEqual([
      'email',
      'id',
      'name',
      'role',
    ])
  })
})
