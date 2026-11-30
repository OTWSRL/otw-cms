import { defineAdmin, type Entry } from '@otwdesign/sdk'
import { describe, expect, it } from 'vitest'
import type { Kernel } from '../src/kernel'
import { bootKernel, formPost, ORIGIN, plugin, redirectOf, signIn } from './helpers'

// A shop's box on Posts: a price it checks before anything is saved, and saves in its own way.
function shop() {
  const saved: string[] = []
  const definition = plugin('shop')
  const admin = defineAdmin(definition, (cms) => {
    cms.admin.metaBox('core.post', {
      name: 'price',
      title: 'Price',
      component: () => null,
      validate: ({ form }) => {
        const price = String(form.get('shop.price') ?? '')
        if (price === '') return null
        return /^\d+$/.test(price) ? null : { 'shop.price': 'Enter a price of 0 or more.' }
      },
      save: ({ form }) => void saved.push(String(form.get('shop.price') ?? '')),
    })
    cms.admin.metaBox('core.post', {
      name: 'sku',
      title: 'SKU',
      component: () => null,
      validate: ({ form }) =>
        String(form.get('shop.sku') ?? '').includes(' ')
          ? { 'shop.sku': 'A SKU has no spaces.' }
          : null,
    })
  })
  return { definition, admin, saved }
}

async function save(kernel: Kernel, cookie: string, fields: Record<string, string>, entry?: Entry) {
  const hidden: Record<string, string> = entry
    ? { id: entry.id, updatedAt: entry.updatedAt.toISOString(), type: entry.type }
    : { type: 'core.post' }
  const response = await kernel.handleApi(
    formPost(
      kernel.actionUrl('core', 'save-entry'),
      { title: '', slug: '', ...hidden, ...fields },
      { cookie, referer: `${ORIGIN}/admin/posts/new` },
    ),
  )
  const { path, flash } = redirectOf(kernel, response)
  return { path, flash, failed: new URL(path, ORIGIN).searchParams.get('failed') }
}

describe('a box’s check before a save', () => {
  it('stops the save, says what’s wrong in every box, and writes nothing', async () => {
    const { definition, admin, saved } = shop()
    const kernel = await bootKernel({ plugins: [definition], admin: [admin] })
    const ada = await signIn(kernel)
    const result = await save(kernel, ada.cookie, {
      title: 'A chair',
      'shop.price': 'twelve',
      'shop.sku': 'CH 1',
    })
    expect(result.flash).toEqual({
      kind: 'error',
      message: 'Nothing was saved yet: see what needs fixing below.',
    })
    expect(result.path).toMatch(/^\/admin\/posts\/new\?failed=[0-9a-f]{32}$/)
    expect((await kernel.content.list({ type: 'core.post' })).total).toBe(0)
    expect(saved).toEqual([])

    // The screen is given back what was typed, and what each box found.
    const kept = await kernel.failedSave(result.failed, ada.user, 'core.post', null)
    expect(kept?.errors).toEqual({
      'shop.price': 'Enter a price of 0 or more.',
      'shop.sku': 'A SKU has no spaces.',
    })
    expect(kept?.form.get('title')).toBe('A chair')
    expect(kept?.form.get('shop.price')).toBe('twelve')
  })

  it('lets a save through once everything checks out', async () => {
    const { definition, admin, saved } = shop()
    const kernel = await bootKernel({ plugins: [definition], admin: [admin] })
    const ada = await signIn(kernel)
    const result = await save(kernel, ada.cookie, { title: 'A chair', 'shop.price': '1200' })
    expect(result.flash?.kind).toBe('notice')
    expect(result.failed).toBeNull()
    expect(saved).toEqual(['1200'])
  })
})

describe('a form whose save failed', () => {
  it('is not kept for other refusals, which go back to the form as they always did', async () => {
    const { definition, admin } = shop()
    const kernel = await bootKernel({ plugins: [definition], admin: [admin] })
    const ada = await signIn(kernel)
    const entry = await kernel.content.create('core.post', { title: 'First' })
    await kernel.content.update(entry.id, { title: 'Changed by someone else' })
    // Someone else saved first: the screen shows what is stored now, and the editor offers the
    // person's own changes again from the browser.
    const result = await save(kernel, ada.cookie, { title: 'What I was writing' }, entry)
    expect(result.flash?.kind).toBe('error')
    expect(result.failed).toBeNull()
    expect(result.path).toBe('/admin/posts/new')
  })

  it('is kept for an entry already saved, under that entry', async () => {
    const { definition, admin } = shop()
    const kernel = await bootKernel({ plugins: [definition], admin: [admin] })
    const ada = await signIn(kernel)
    const entry = await kernel.content.create('core.post', { title: 'First' })
    const result = await save(
      kernel,
      ada.cookie,
      { title: 'Second thoughts', 'shop.price': 'free' },
      entry,
    )
    expect(result.path).toMatch(new RegExp(`^/admin/posts/${entry.id}\\?failed=`))
    const kept = await kernel.failedSave(result.failed, ada.user, 'core.post', entry.id)
    expect(kept?.form.get('title')).toBe('Second thoughts')
    expect(kept?.errors).toEqual({ 'shop.price': 'Enter a price of 0 or more.' })
    expect((await kernel.content.get(entry.id))?.title).toBe('First')
  })

  it('is given back only to the person who sent it, for the entry it was for', async () => {
    const { definition, admin } = shop()
    const kernel = await bootKernel({ plugins: [definition], admin: [admin] })
    const ada = await signIn(kernel)
    const bob = await signIn(kernel)
    const { failed } = await save(kernel, ada.cookie, { title: 'Mine', 'shop.price': 'x' })
    expect(await kernel.failedSave(failed, bob.user, 'core.post', null)).toBeNull()
    expect(await kernel.failedSave(failed, ada.user, 'core.page', null)).toBeNull()
    expect(
      await kernel.failedSave(
        failed,
        ada.user,
        'core.post',
        '00000000-0000-4000-8000-000000000000',
      ),
    ).toBeNull()
    expect(await kernel.failedSave('nonsense', ada.user, 'core.post', null)).toBeNull()
    expect(await kernel.failedSave(['a'], ada.user, 'core.post', null)).toBeNull()
    expect(await kernel.failedSave(failed, ada.user, 'core.post', null)).not.toBeNull()
  })
})

describe('an action’s error that names where to go', () => {
  it('sends the person there with its message, and only ever to this site', async () => {
    const definition = plugin('shop')
    const { ActionError } = await import('@otwdesign/sdk')
    const admin = defineAdmin(definition, (cms) => {
      cms.admin.action({
        name: 'pack',
        capability: 'core.access_admin',
        handler: ({ form }) => {
          throw new ActionError('Pick the items first.', { redirect: String(form.get('to')) })
        },
      })
    })
    const kernel = await bootKernel({ plugins: [definition], admin: [admin] })
    const ada = await signIn(kernel)
    const post = (to: string) =>
      kernel
        .handleApi(
          formPost(
            kernel.actionUrl('shop', 'pack'),
            { to },
            {
              cookie: ada.cookie,
              referer: `${ORIGIN}/admin/shop`,
            },
          ),
        )
        .then((response) => redirectOf(kernel, response))
    expect(await post('/admin/shop/orders/7')).toMatchObject({
      path: '/admin/shop/orders/7',
      flash: { kind: 'error', message: 'Pick the items first.' },
    })
    expect((await post('https://evil.example/')).path).toBe('/admin/shop')
    expect((await post('//evil.example')).path).toBe('/admin/shop')
  })
})
