import { networkInterfaces } from 'node:os'
import { expect, request as playwrightRequest, test } from '@playwright/test'

// The Library fixture's holds page: a form a signed-out visitor posts with no script, and an
// API route that each visitor may call twice an hour.

test('a signed-out visitor posts a site form: a message, a cookie, no script', async ({ page }) => {
  await page.goto('/library/holds')
  await expect(page.locator('[data-held]')).toHaveText('Nothing is held for you.')

  await page.getByLabel('Book').fill('ulysses')
  await page.getByRole('button', { name: 'Hold it' }).click()
  await expect(page).toHaveURL(/\/library\/holds\?flash=/)
  await expect(page.getByRole('status')).toHaveText('Ulysses is held for you.')
  await expect(page.locator('[data-held]')).toHaveText('Held for you: ulysses')
  // The cookie is the site's alone and out of the page's scripts' reach.
  const cookies = await page.context().cookies()
  expect(cookies.find((cookie) => cookie.name === 'library_hold')).toMatchObject({
    value: 'ulysses',
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
  })
  expect(await page.evaluate(() => document.cookie)).not.toContain('library_hold')

  // A refusal comes back to the form as a message; nothing else changes.
  await page.getByLabel('Book').fill('no-such-book')
  await page.getByRole('button', { name: 'Hold it' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Choose a book' })).toBeVisible()
  await expect(page.locator('[data-held]')).toHaveText('Held for you: ulysses')

  // Four an hour: the fifth is turned away before the action looks at it.
  await page.getByLabel('Book').fill('the-waves')
  await page.getByRole('button', { name: 'Hold it' }).click()
  await page.getByLabel('Book').fill('middlemarch')
  await page.getByRole('button', { name: 'Hold it' }).click()
  await expect(page.locator('[data-held]')).toHaveText('Held for you: middlemarch')
  await page.getByLabel('Book').fill('ulysses')
  await page.getByRole('button', { name: 'Hold it' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Too many attempts' })).toBeVisible()
  await expect(page.locator('[data-held]')).toHaveText('Held for you: middlemarch')
})

test('another site can’t post a visitor’s form for them', async ({ request }) => {
  const response = await request.post('/api/p/library/actions/hold', {
    form: { book: 'ulysses' },
    headers: { origin: 'https://evil.example' },
    maxRedirects: 0,
  })
  expect(response.status()).toBe(403)
  expect(response.headers()['set-cookie']).toBeUndefined()
})

test('a rate limit counts each visitor by where their connection comes from', async ({
  request,
  baseURL,
}) => {
  const path = '/api/p/library/twice'
  expect((await request.get(path)).status()).toBe(200)
  // A header saying it's someone else changes nothing: the site trusts no proxy here.
  const second = await request.get(path, { headers: { 'x-forwarded-for': '198.51.100.7' } })
  expect(second.status()).toBe(200)
  const third = await request.get(path, { headers: { 'x-forwarded-for': '198.51.100.8' } })
  expect(third.status()).toBe(429)
  expect(Number(third.headers()['retry-after'])).toBeGreaterThan(0)

  // The same server reached from another address is another visitor. If the site couldn't
  // tell addresses apart, everyone would share the count and this would be a 429 too.
  const port = new URL(baseURL!).port
  const others = [
    '[::1]',
    '127.0.0.1',
    ...Object.values(networkInterfaces())
      .flat()
      .filter((address) => address && !address.internal && address.family === 'IPv4')
      .map((address) => address!.address),
  ]
  const statuses: number[] = []
  for (const host of others) {
    const other = await playwrightRequest.newContext({ baseURL: `http://${host}:${port}` })
    try {
      // A few seconds at most: a tunnel's address (a VPN's) may take no connection and
      // refuse none, and would otherwise hold the test until it runs out of time.
      statuses.push((await other.get(path, { timeout: 3_000 })).status())
    } catch {
      // Not an address this server listens on, or one that doesn't answer.
    } finally {
      await other.dispose()
    }
  }
  // At least one of them isn't the address the first three came from.
  expect(statuses).toContain(200)
})
