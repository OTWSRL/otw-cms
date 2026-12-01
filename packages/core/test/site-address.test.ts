import type { OutgoingMail } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'
import { isLoopback } from '../src/core-plugin'
import type { Kernel } from '../src/kernel'
import { bootKernel, PASSWORD, plugin, signIn } from './helpers'

/** A site that can send email, and its mailbox. */
async function site(settings: Record<string, unknown> = {}) {
  const inbox: OutgoingMail[] = []
  const mailer = plugin('mailer', {
    setup(cms) {
      cms.mail.transport({ send: async (message) => void inbox.push(message) })
    },
  })
  const kernel = await bootKernel({ plugins: [mailer], settings })
  return { kernel, inbox }
}

/** A form posted to one of core's actions at `host`, as a browser there posts it. */
const post = (
  kernel: Kernel,
  host: string,
  name: string,
  fields: Record<string, string>,
  cookie = '',
) =>
  kernel.handleApi(
    new Request(`${host}${kernel.actionUrl('core', name)}`, {
      method: 'POST',
      headers: {
        origin: host,
        'content-type': 'application/x-www-form-urlencoded',
        ...(cookie ? { cookie } : {}),
      },
      body: new URLSearchParams(fields).toString(),
    }),
  )

/** Where the link in a password-reset email points, when a stranger asks through `host`. */
async function resetLinkAskedThrough(kernel: Kernel, inbox: OutgoingMail[], host: string) {
  await kernel.auth
    .createUser({ email: 'victim@example.com', role: 'customer', password: PASSWORD })
    .catch(() => undefined)
  inbox.length = 0
  await post(kernel, host, 'account-lost-password', { email: 'victim@example.com' })
  return /https?:\/\/[^\s/]+/.exec(inbox[0]?.text ?? '')?.[0] ?? null
}

const EVIL = 'http://evil.example'

describe('the site’s address, in the links its emails carry', () => {
  it('is where the site was set up, whatever host a later request names', async () => {
    const { kernel, inbox } = await site()
    const done = await post(kernel, 'https://shop.example', 'setup', {
      name: 'Ada',
      email: 'ada@example.com',
      password: PASSWORD,
    })
    expect(done.status).toBe(303)
    expect(await resetLinkAskedThrough(kernel, inbox, EVIL)).toBe('https://shop.example')
    expect(await resetLinkAskedThrough(kernel, inbox, 'https://shop.example')).toBe(
      'https://shop.example',
    )
  })

  it('is filled in, on a site that had none, the next time an administrator uses the admin', async () => {
    const { kernel, inbox } = await site()
    const admin = await signIn(kernel)
    const saved = await post(
      kernel,
      'https://shop.example',
      'profile-save',
      { name: 'Ada' },
      admin.cookie,
    )
    expect(saved.status).toBe(303)
    expect(await resetLinkAskedThrough(kernel, inbox, EVIL)).toBe('https://shop.example')
    // It is kept: another server of the same site, started later, has it too.
    const inbox2: OutgoingMail[] = []
    const second = await bootKernel({
      plugins: [
        plugin('mailer', {
          setup(cms) {
            cms.mail.transport({ send: async (message) => void inbox2.push(message) })
          },
        }),
      ],
      db: kernel.db,
    })
    expect(await resetLinkAskedThrough(second, inbox2, EVIL)).toBe('https://shop.example')
    // Once set, it stays: an administrator at another address changes nothing.
    await post(kernel, 'https://other.example', 'profile-save', { name: 'Ada' }, admin.cookie)
    expect(await resetLinkAskedThrough(kernel, inbox, EVIL)).toBe('https://shop.example')
  })

  it('is not decided by someone who doesn’t run the site, nor by a stranger', async () => {
    const { kernel, inbox } = await site()
    const editor = await signIn(kernel, 'editor')
    await post(kernel, EVIL, 'profile-save', { name: 'Ed' }, editor.cookie)
    await post(kernel, EVIL, 'profile-save', { name: 'Nobody' })
    await post(kernel, EVIL, 'account-lost-password', { email: 'nobody@example.com' })
    // Nothing was adopted: an administrator's address still is, when one comes.
    const admin = await signIn(kernel)
    await post(kernel, 'https://shop.example', 'profile-save', { name: 'Ada' }, admin.cookie)
    expect(await resetLinkAskedThrough(kernel, inbox, EVIL)).toBe('https://shop.example')
  })

  it('leaves the one in Settings alone', async () => {
    const { kernel, inbox } = await site({ 'site.url': 'https://real.example' })
    const admin = await signIn(kernel)
    await post(kernel, 'https://shop.example', 'profile-save', { name: 'Ada' }, admin.cookie)
    expect(await resetLinkAskedThrough(kernel, inbox, EVIL)).toBe('https://real.example')
  })

  it('never takes a developer’s own machine for the site’s address', async () => {
    const { kernel, inbox } = await site()
    const admin = await signIn(kernel)
    for (const local of ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000']) {
      await post(kernel, local, 'profile-save', { name: 'Ada' }, admin.cookie)
    }
    await post(kernel, 'https://shop.example', 'profile-save', { name: 'Ada' }, admin.cookie)
    expect(await resetLinkAskedThrough(kernel, inbox, EVIL)).toBe('https://shop.example')
    for (const host of ['localhost', 'app.localhost', '127.0.0.1', '127.8.9.1', '[::1]', '::1']) {
      expect(isLoopback(host), host).toBe(true)
    }
    for (const host of ['shop.example', 'localhost.example', '128.0.0.1', '10.0.0.1']) {
      expect(isLoopback(host), host).toBe(false)
    }
  })
})
