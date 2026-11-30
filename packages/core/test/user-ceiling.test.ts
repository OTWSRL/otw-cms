import type { OutgoingMail, User } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'
import { CapabilityStore } from '../src/capabilities'
import type { Kernel } from '../src/kernel'
import { bootKernel, formPost, ORIGIN, PASSWORD, plugin, redirectOf, signIn } from './helpers'

declare module '@otwdesign/sdk' {
  interface Capabilities {
    'shop.a': true
    'shop.b': true
    'shop.c': true
  }
}

// What a shop plugin does for its managers: a role below administrator that looks after users.
const shop = plugin('shop', {
  setup(cms) {
    cms.auth.grant('editor', ['core.manage_users'])
  },
})

async function site(extra = [] as ReturnType<typeof plugin>[]) {
  const inbox: OutgoingMail[] = []
  const mailer = plugin('mailer', {
    setup(cms) {
      cms.mail.transport({ send: async (message) => void inbox.push(message) })
    },
  })
  const kernel = await bootKernel({ plugins: [shop, mailer, ...extra] })
  return { kernel, inbox }
}

const post = (
  kernel: Kernel,
  name: string,
  fields: Record<string, string | string[]>,
  cookie: string,
) =>
  kernel
    .handleApi(
      formPost(kernel.actionUrl('core', name), fields, { cookie, referer: `${ORIGIN}/admin` }),
    )
    .then((response) => redirectOf(kernel, response))

const roleOf = async (kernel: Kernel, user: User) => (await kernel.users.get(user.id))?.role

describe('which roles cover which', () => {
  const store = () => {
    const capabilities = new CapabilityStore(
      () => {},
      () => {},
    )
    for (const name of ['shop.a', 'shop.b', 'shop.c']) {
      capabilities.capability('shop', name, { label: name })
    }
    capabilities.role('shop', 'administrator', { label: 'Administrator' })
    capabilities.role('shop', 'manager', { label: 'Manager', capabilities: ['shop.a', 'shop.b'] })
    capabilities.role('shop', 'clerk', { label: 'Clerk', capabilities: ['shop.a'] })
    capabilities.role('shop', 'packer', { label: 'Packer', capabilities: ['shop.c'] })
    capabilities.seal()
    return capabilities
  }

  it('is when everything the role allows, the other allows too', () => {
    const capabilities = store()
    expect(capabilities.covers('manager', 'clerk')).toBe(true)
    expect(capabilities.covers('manager', 'manager')).toBe(true)
    expect(capabilities.covers('clerk', 'manager')).toBe(false)
    // Neither holds all of the other's: no ceiling either way.
    expect(capabilities.covers('manager', 'packer')).toBe(false)
    expect(capabilities.covers('packer', 'clerk')).toBe(false)
  })

  it('puts administrators above every role and nobody above them', () => {
    const capabilities = store()
    expect(capabilities.covers('administrator', 'manager')).toBe(true)
    expect(capabilities.covers('administrator', 'administrator')).toBe(true)
    expect(capabilities.covers('manager', 'administrator')).toBe(false)
  })

  it('covers nothing it doesn’t know: a role whose plugin is off may allow anything again', () => {
    const capabilities = store()
    expect(capabilities.covers('manager', 'gone')).toBe(false)
    expect(capabilities.covers('gone', 'clerk')).toBe(false)
    expect(capabilities.covers('gone', 'gone')).toBe(false)
    expect(capabilities.covers('administrator', 'gone')).toBe(true)
  })
})

describe('a user manager who isn’t an administrator', () => {
  it('can’t make themselves an administrator', async () => {
    const { kernel } = await site()
    await signIn(kernel)
    const editor = await signIn(kernel, 'editor')
    const bulk = await post(
      kernel,
      'set-role',
      { users: [editor.user.id], role: 'administrator' },
      editor.cookie,
    )
    expect(bulk.flash?.kind).toBe('error')
    const form = await post(
      kernel,
      'user-save',
      { user: editor.user.id, name: 'Me', email: editor.user.email, role: 'administrator' },
      editor.cookie,
    )
    expect(form.flash).toEqual({ kind: 'error', message: 'You can’t change your own role.' })
    expect(await roleOf(kernel, editor.user)).toBe('editor')
  })

  it('can’t add an administrator, or promote someone to one', async () => {
    const { kernel } = await site()
    await signIn(kernel)
    const editor = await signIn(kernel, 'editor')
    const customer = await signIn(kernel, 'customer')
    const added = await post(
      kernel,
      'create-user',
      { email: 'mole@b.co', role: 'administrator', password: PASSWORD },
      editor.cookie,
    )
    expect(added.flash?.kind).toBe('error')
    expect((await kernel.auth.listUsers()).map((user) => user.email)).not.toContain('mole@b.co')
    const promoted = await post(
      kernel,
      'set-role',
      { users: [customer.user.id], role: 'administrator' },
      editor.cookie,
    )
    expect(promoted.flash?.kind).toBe('error')
    expect(await roleOf(kernel, customer.user)).toBe('customer')
  })

  it('can’t take over an administrator: no new address, reset link, sign-out or demotion', async () => {
    const { kernel, inbox } = await site()
    const admin = await signIn(kernel)
    // A second one, so "the site needs an administrator" isn't what refuses below.
    await signIn(kernel)
    const editor = await signIn(kernel, 'editor')
    const saved = await post(
      kernel,
      'user-save',
      { user: admin.user.id, name: 'Owned', email: 'thief@b.co' },
      editor.cookie,
    )
    expect(saved.status).toBe(403)
    expect(await kernel.users.get(admin.user.id)).toMatchObject({
      email: admin.user.email,
      name: admin.user.name,
    })
    const reset = await post(kernel, 'user-send-reset', { user: admin.user.id }, editor.cookie)
    expect(reset.status).toBe(403)
    expect(inbox).toEqual([])
    const out = await post(kernel, 'user-sessions', { user: admin.user.id }, editor.cookie)
    expect(out.status).toBe(403)
    expect(await kernel.auth.userForSession(admin.cookie.split('=')[1])).not.toBeNull()
    const demoted = await post(
      kernel,
      'set-role',
      { users: [admin.user.id], role: 'customer' },
      editor.cookie,
    )
    expect(demoted.flash?.kind).toBe('error')
    expect(await roleOf(kernel, admin.user)).toBe('administrator')
    expect(await kernel.resolveAdminPage(`/admin/users/${admin.user.id}`, {}, editor.user)).toEqual(
      { kind: 'forbidden' },
    )
  })

  it('changes nobody when one of the selected users is above them', async () => {
    const { kernel } = await site()
    const admin = await signIn(kernel)
    await signIn(kernel)
    const editor = await signIn(kernel, 'editor')
    const author = await signIn(kernel, 'author')
    const both = await post(
      kernel,
      'set-role',
      { users: [author.user.id, admin.user.id], role: 'customer' },
      editor.cookie,
    )
    expect(both.flash?.kind).toBe('error')
    expect(await roleOf(kernel, author.user)).toBe('author')
    expect(await roleOf(kernel, admin.user)).toBe('administrator')
  })

  it('still adds, edits, signs out and re-roles users within their own role', async () => {
    const { kernel, inbox } = await site()
    await signIn(kernel)
    const editor = await signIn(kernel, 'editor')
    const author = await signIn(kernel, 'author')
    const added = await post(
      kernel,
      'create-user',
      { email: 'new@b.co', role: 'author', password: PASSWORD },
      editor.cookie,
    )
    expect(added.flash).toEqual({ kind: 'notice', message: 'Added new@b.co.' })
    expect(
      await kernel.resolveAdminPage(`/admin/users/${author.user.id}`, {}, editor.user),
    ).toMatchObject({ kind: 'user-edit' })
    const saved = await post(
      kernel,
      'user-save',
      { user: author.user.id, name: 'Ann', email: 'ann@b.co', role: 'editor' },
      editor.cookie,
    )
    expect(saved.flash).toEqual({ kind: 'notice', message: 'User updated.' })
    expect(await kernel.users.get(author.user.id)).toMatchObject({
      name: 'Ann',
      email: 'ann@b.co',
      role: 'editor',
    })
    expect(inbox.at(-1)?.subject).toBe('[My Site] Your email address was changed')
    const out = await post(kernel, 'user-sessions', { user: author.user.id }, editor.cookie)
    expect(out.flash?.kind).toBe('notice')
    expect(await kernel.auth.userForSession(author.cookie.split('=')[1])).toBeNull()
    const reset = await post(kernel, 'user-send-reset', { user: author.user.id }, editor.cookie)
    expect(reset.flash?.kind).toBe('notice')
    const back = await post(
      kernel,
      'set-role',
      { users: [author.user.id], role: 'customer' },
      editor.cookie,
    )
    expect(back.flash).toEqual({ kind: 'notice', message: 'Updated ann@b.co.' })
  })

  it('is offered only the roles they may give', async () => {
    const { kernel } = await site()
    const admin = await signIn(kernel)
    const editor = await signIn(kernel, 'editor')
    const author = await signIn(kernel, 'author')
    const ids = (roles: { id: string }[]) => roles.map((role) => role.id)
    expect(ids(kernel.rolesToGive(editor.user))).not.toContain('administrator')
    expect(ids(kernel.rolesToGive(editor.user))).toEqual(
      expect.arrayContaining(['editor', 'author', 'customer']),
    )
    expect(ids(kernel.rolesToGive(admin.user))).toContain('administrator')
    // For one user: none for yourself, none for someone above you.
    expect(kernel.rolesToGive(editor.user, editor.user)).toEqual([])
    expect(kernel.rolesToGive(editor.user, admin.user)).toEqual([])
    expect(ids(kernel.rolesToGive(editor.user, author.user))).toContain('editor')
    expect(kernel.rolesToGive(author.user)).toEqual([])
  })
})

describe('an administrator', () => {
  it('can’t change their own role, and still changes everyone else’s', async () => {
    const { kernel } = await site()
    const admin = await signIn(kernel)
    const second = await signIn(kernel)
    const own = await post(
      kernel,
      'set-role',
      { users: [admin.user.id], role: 'editor' },
      admin.cookie,
    )
    expect(own.flash).toEqual({ kind: 'error', message: 'You can’t change your own role.' })
    expect(await roleOf(kernel, admin.user)).toBe('administrator')
    const other = await post(
      kernel,
      'set-role',
      { users: [second.user.id], role: 'editor' },
      admin.cookie,
    )
    expect(other.flash?.kind).toBe('notice')
    expect(await roleOf(kernel, second.user)).toBe('editor')
  })
})

describe('the auth service, for whoever calls it', () => {
  it('holds the ceiling for a user acting, and has none for the system', async () => {
    const { kernel } = await site()
    const admin = await signIn(kernel)
    const editor = await signIn(kernel, 'editor')
    const customer = await signIn(kernel, 'customer')
    const acting = kernel.auth.acting(editor.user)
    await expect(acting.setRoles([customer.user.id], 'administrator')).rejects.toMatchObject({
      code: 'forbidden',
    })
    await expect(acting.setRoles([admin.user.id], 'customer')).rejects.toMatchObject({
      code: 'forbidden',
    })
    await expect(acting.setRoles([editor.user.id], 'customer')).rejects.toMatchObject({
      code: 'own_role',
    })
    await expect(
      acting.createUser({ email: 'x@b.co', role: 'administrator', password: PASSWORD }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(acting.change(admin.user.id, async () => 'done')).rejects.toMatchObject({
      code: 'forbidden',
    })
    await expect(acting.change(customer.user.id, async (user) => user.email)).resolves.toBe(
      customer.user.email,
    )
    // The system (setup, a command, a plugin's own code) decides for itself.
    await expect(kernel.auth.setRole(customer.user.id, 'administrator')).resolves.toMatchObject({
      role: 'administrator',
    })
  })

  it('goes by the role the user has now, not the one their session started with', async () => {
    const { kernel } = await site()
    await signIn(kernel)
    const editor = await signIn(kernel, 'editor')
    const author = await signIn(kernel, 'author')
    // Demoted since the page was loaded: the stale user object still says editor.
    await kernel.auth.setRole(editor.user.id, 'customer')
    const acting = kernel.auth.acting(editor.user)
    await expect(acting.setRoles([author.user.id], 'customer')).rejects.toMatchObject({
      code: 'forbidden',
    })
    await expect(acting.change(author.user.id, async () => 'done')).rejects.toMatchObject({
      code: 'forbidden',
    })
  })
})

describe('a plugin narrowing who may change whom', () => {
  it('is asked through the meta capabilities, on top of the ceiling', async () => {
    const strict = plugin('strict', {
      setup(cms) {
        // Editors look after customers only.
        cms.auth.extendCapability('core.edit_user', (required, user, target) =>
          user.role === 'editor' && target.role !== 'customer' ? false : required,
        )
      },
    })
    const { kernel } = await site([strict])
    await signIn(kernel)
    const editor = await signIn(kernel, 'editor')
    const author = await signIn(kernel, 'author')
    const customer = await signIn(kernel, 'customer')
    expect(kernel.can(editor.user, 'core.edit_user', author.user)).toBe(false)
    expect(kernel.can(editor.user, 'core.edit_user', customer.user)).toBe(true)
    const refused = await post(
      kernel,
      'user-save',
      { user: author.user.id, name: 'No', email: author.user.email },
      editor.cookie,
    )
    expect(refused.status).toBe(403)
    const allowed = await post(
      kernel,
      'user-save',
      { user: customer.user.id, name: 'Yes', email: customer.user.email },
      editor.cookie,
    )
    expect(allowed.flash?.kind).toBe('notice')
  })
})
