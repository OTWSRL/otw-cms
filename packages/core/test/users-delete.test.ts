import type { User } from '@otwdesign/sdk'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { Kernel } from '../src/kernel'
import { bootKernel, formPost, ORIGIN, plugin, redirectOf, signIn } from './helpers'

// A role below administrator that looks after users, as a shop gives its managers.
const shop = plugin('shop', {
  setup(cms) {
    cms.auth.grant('editor', ['core.manage_users'])
  },
})

const post = (kernel: Kernel, fields: Record<string, string | string[]>, cookie: string) =>
  kernel
    .handleApi(
      formPost(kernel.actionUrl('core', 'users-delete'), fields, {
        cookie,
        referer: `${ORIGIN}/admin/users/delete`,
      }),
    )
    .then((response) => redirectOf(kernel, response))

const exists = async (kernel: Kernel, user: User) => (await kernel.users.get(user.id)) !== null

async function count(kernel: Kernel, table: string, userId: string): Promise<number> {
  const result = (await kernel.db.execute(
    sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE user_id = ${userId}::uuid`,
  )) as unknown as { rows: { n: number }[] }
  return result.rows[0]!.n
}

describe('deleting users', () => {
  it('deletes an account for good, with its sessions, and keeps what it wrote without an author', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const admin = await signIn(kernel)
    const author = await signIn(kernel, 'author')
    const post1 = await kernel.content.create('core.post', {
      title: 'Kept',
      status: 'published',
      authorId: author.user.id,
    })
    expect(await count(kernel, 'cms_sessions', author.user.id)).toBe(1)
    expect(await kernel.auth.hasContent([author.user.id])).toBe(true)

    const deleted = await kernel.auth.acting(admin.user).deleteUsers([author.user.id])
    expect(deleted.map((user) => user.email)).toEqual([author.user.email])
    expect(await exists(kernel, author.user)).toBe(false)
    expect(await count(kernel, 'cms_sessions', author.user.id)).toBe(0)
    expect(await kernel.auth.userForSession(author.cookie.split('=')[1])).toBeNull()
    const kept = await kernel.content.get(post1.id)
    expect(kept).toMatchObject({ title: 'Kept', status: 'published', authorId: null })
    // Their address is free again.
    await kernel.auth.createUser({
      email: author.user.email,
      role: 'author',
      password: 'another long password',
    })
  })

  it('gives what they wrote and uploaded to someone who is staying, when asked', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const admin = await signIn(kernel)
    const leaving = await signIn(kernel, 'author')
    const other = await signIn(kernel, 'author')
    const heir = await signIn(kernel, 'editor')
    const theirs = await kernel.content.create('core.post', {
      title: 'Theirs',
      authorId: leaving.user.id,
    })
    const someoneElses = await kernel.content.create('core.post', {
      title: 'Not theirs',
      authorId: other.user.id,
    })
    const file = await kernel.media.upload(
      { name: 'notes.txt', data: new TextEncoder().encode('notes') },
      { by: leaving.user.id },
    )
    expect(file.authorId).toBe(leaving.user.id)
    await kernel.auth
      .acting(admin.user)
      .deleteUsers([leaving.user.id], { reassignTo: heir.user.id })
    expect((await kernel.content.get(theirs.id))?.authorId).toBe(heir.user.id)
    expect((await kernel.content.get(someoneElses.id))?.authorId).toBe(other.user.id)
    expect((await kernel.media.get(file.id))?.authorId).toBe(heir.user.id)
    expect(await kernel.auth.hasContent([heir.user.id])).toBe(true)
  })

  it('refuses an heir who is leaving too, one who isn’t a user, and changes nothing', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const admin = await signIn(kernel)
    const one = await signIn(kernel, 'author')
    const two = await signIn(kernel, 'author')
    const acting = kernel.auth.acting(admin.user)
    for (const reassignTo of [two.user.id, '00000000-0000-4000-8000-000000000000', 'not-an-id']) {
      await expect(
        acting.deleteUsers([one.user.id, two.user.id], { reassignTo }),
      ).rejects.toMatchObject({ code: 'invalid_input' })
    }
    expect([await exists(kernel, one.user), await exists(kernel, two.user)]).toEqual([true, true])
  })

  it('never deletes one’s own account, alone or among others', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const admin = await signIn(kernel)
    const author = await signIn(kernel, 'author')
    const acting = kernel.auth.acting(admin.user)
    await expect(acting.deleteUsers([admin.user.id])).rejects.toMatchObject({
      code: 'own_account',
    })
    await expect(acting.deleteUsers([author.user.id, admin.user.id])).rejects.toMatchObject({
      code: 'own_account',
    })
    expect(await exists(kernel, author.user)).toBe(true)
  })

  it('deletes all of them or none: one who is gone, or isn’t an id, stops it', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const admin = await signIn(kernel)
    const author = await signIn(kernel, 'author')
    const acting = kernel.auth.acting(admin.user)
    for (const ids of [
      [author.user.id, '00000000-0000-4000-8000-000000000000'],
      [author.user.id, "' OR true --"],
      [],
    ]) {
      await expect(acting.deleteUsers(ids)).rejects.toMatchObject({ code: 'not_found' })
    }
    expect(await exists(kernel, author.user)).toBe(true)
    const many = Array.from(
      { length: 101 },
      (_, n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    )
    await expect(acting.deleteUsers(many)).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('holds a manager to users their role covers', async () => {
    const kernel = await bootKernel({ plugins: [shop] })
    const admin = await signIn(kernel)
    const manager = await signIn(kernel, 'editor')
    const author = await signIn(kernel, 'author')
    const acting = kernel.auth.acting(manager.user)
    await expect(acting.deleteUsers([admin.user.id])).rejects.toMatchObject({ code: 'forbidden' })
    await expect(acting.deleteUsers([author.user.id, admin.user.id])).rejects.toMatchObject({
      code: 'forbidden',
    })
    expect(await exists(kernel, author.user)).toBe(true)
    await acting.deleteUsers([author.user.id])
    expect(await exists(kernel, author.user)).toBe(false)
  })

  it('goes by the role the one deleting has now, not the one they were shown with', async () => {
    const kernel = await bootKernel({ plugins: [shop] })
    const admin = await signIn(kernel)
    const other = await signIn(kernel)
    await kernel.auth.setRole(admin.user.id, 'author')
    await expect(kernel.auth.acting(admin.user).deleteUsers([other.user.id])).rejects.toMatchObject(
      { code: 'forbidden' },
    )
    // And someone deleted since can delete nobody.
    const ghost = await signIn(kernel)
    await kernel.auth.acting(other.user).deleteUsers([ghost.user.id])
    await expect(kernel.auth.acting(ghost.user).deleteUsers([admin.user.id])).rejects.toMatchObject(
      { code: 'forbidden' },
    )
  })

  it('tells plugins before and after, in the same transaction, with the heir', async () => {
    const seen: string[] = []
    const watcher = plugin('watcher', {
      setup(cms) {
        cms.hooks.addAction('user.deleting', async ({ user, reassignTo }) => {
          const still = await cms.users.get(user.id)
          seen.push(`deleting ${user.email}, there: ${still !== null}, to: ${reassignTo?.email}`)
        })
        cms.hooks.addAction('user.deleted', async ({ user }) => {
          const still = await cms.users.get(user.id)
          seen.push(`deleted ${user.email}, there: ${still !== null}`)
        })
      },
    })
    const kernel = await bootKernel({ plugins: [watcher] })
    const admin = await signIn(kernel)
    const author = await signIn(kernel, 'author')
    await kernel.auth.acting(admin.user).deleteUsers([author.user.id], {
      reassignTo: admin.user.id,
    })
    expect(seen).toEqual([
      `deleting ${author.user.email}, there: true, to: ${admin.user.email}`,
      `deleted ${author.user.email}, there: false`,
    ])
  })
})

describe('the admin’s Delete', () => {
  it('deletes the users the form names and says how many', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const admin = await signIn(kernel)
    const one = await signIn(kernel, 'author')
    const two = await signIn(kernel, 'customer')
    expect(await post(kernel, { users: [one.user.id, two.user.id] }, admin.cookie)).toMatchObject({
      path: '/admin/users',
      flash: { kind: 'notice', message: '2 users deleted.' },
    })
    expect([await exists(kernel, one.user), await exists(kernel, two.user)]).toEqual([false, false])
  })

  it('attributes their content to the user whose email address the form gives', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const admin = await signIn(kernel)
    const author = await signIn(kernel, 'author')
    const entry = await kernel.content.create('core.post', {
      title: 'Theirs',
      authorId: author.user.id,
    })
    const wrong = await post(
      kernel,
      { users: author.user.id, content: 'reassign', reassign_to: 'nobody@cms.test' },
      admin.cookie,
    )
    expect(wrong.flash).toMatchObject({ kind: 'error' })
    expect(await exists(kernel, author.user)).toBe(true)
    const done = await post(
      kernel,
      { users: author.user.id, content: 'reassign', reassign_to: admin.user.email.toUpperCase() },
      admin.cookie,
    )
    expect(done.flash).toMatchObject({ kind: 'notice', message: 'User deleted.' })
    expect((await kernel.content.get(entry.id))?.authorId).toBe(admin.user.id)
  })

  it('is refused to someone who doesn’t manage users, and for one’s own account', async () => {
    const kernel = await bootKernel({ plugins: [] })
    const admin = await signIn(kernel)
    const editor = await signIn(kernel, 'editor')
    const author = await signIn(kernel, 'author')
    const response = await kernel.handleApi(
      formPost(
        kernel.actionUrl('core', 'users-delete'),
        { users: author.user.id },
        { cookie: editor.cookie },
      ),
    )
    expect(response.status).toBe(403)
    expect(await exists(kernel, author.user)).toBe(true)
    const own = await post(kernel, { users: [author.user.id, admin.user.id] }, admin.cookie)
    expect(own.flash).toMatchObject({
      kind: 'error',
      message: 'You can’t delete your own account.',
    })
    expect(await exists(kernel, author.user)).toBe(true)
    expect((await post(kernel, {}, admin.cookie)).flash).toMatchObject({ kind: 'error' })
  })

  it('asks a plugin’s narrowing of core.delete_user first', async () => {
    const keeper = plugin('keeper', {
      setup(cms) {
        cms.auth.extendCapability('core.delete_user', (required, _user, target) =>
          (target as User).role === 'customer' ? false : required,
        )
      },
    })
    const kernel = await bootKernel({ plugins: [keeper] })
    const admin = await signIn(kernel)
    const customer = await signIn(kernel, 'customer')
    const author = await signIn(kernel, 'author')
    expect(kernel.can(admin.user, 'core.delete_user', customer.user)).toBe(false)
    expect(kernel.can(admin.user, 'core.delete_user', author.user)).toBe(true)
    expect(kernel.can(admin.user, 'core.delete_user', admin.user)).toBe(false)
    const refused = await post(kernel, { users: [author.user.id, customer.user.id] }, admin.cookie)
    expect(refused.flash).toMatchObject({
      kind: 'error',
      message: `You can’t delete ${customer.user.email}.`,
    })
    expect(await exists(kernel, author.user)).toBe(true)
  })
})
