import { networkInterfaces } from 'node:os'
import { expect, request as playwrightRequest, test } from '@playwright/test'
import { notice, signInAsAdmin } from './helpers'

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

test('another site’s page reads and posts only where a route lets it, and comes as a stranger', async ({
  page,
  baseURL,
}) => {
  // The same server at 127.0.0.1 is another site to a browser: a different origin.
  const port = new URL(baseURL!).port
  const other = `http://127.0.0.1:${port}`
  const api = `${baseURL}/api/p/library`
  /** What a script on the other site's page gets from a fetch: the answer, or that it was blocked. */
  const from = (url: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
    page.evaluate(
      async ([target, options]) => {
        try {
          const response = await fetch(target!, { ...options, credentials: 'include' })
          return {
            status: response.status,
            body: (await response.json()) as Record<string, unknown>,
            ticket: response.headers.get('library-ticket'),
          }
        } catch {
          return 'blocked'
        }
      },
      [url, init] as const,
    )

  // Signed in on the site itself, so there is a session a careless route could have used.
  await signInAsAdmin(page)
  await page.goto(`${other}/`)

  // Any site may read the hours. `credentials: 'include'` is refused by the browser for `*`.
  expect(
    await page.evaluate(
      async (url) => (await (await fetch(url)).json()) as unknown,
      `${api}/hours`,
    ),
  ).toEqual({ opens: '09:00', closes: '18:00' })
  // A route that lets no site in: the page can't read it, and can't post to it.
  expect(await from(`${api}/twice`)).toBe('blocked')
  // Reserving is for listed sites, and this one isn't yet.
  const reserve = { method: 'POST', headers: { 'Library-Card': 'C-42' } }
  expect(await from(`${api}/reserve`, reserve)).toBe('blocked')

  await page.goto('/admin/settings')
  await page.getByLabel('Sites that may use the API').fill(other)
  await page.getByRole('button', { name: 'Save Changes' }).click()
  await notice(page, 'Settings saved.')
  await page.goto(`${other}/`)
  // Listed: the post goes through with its header, its page reads the answer and the header
  // the route exposes, and the admin's session cookie counted for nothing.
  expect(
    await page.evaluate(
      async ([url, card]) => {
        const response = await fetch(url!, { method: 'POST', headers: { 'Library-Card': card! } })
        return {
          body: (await response.json()) as unknown,
          ticket: response.headers.get('library-ticket'),
        }
      },
      [`${api}/reserve`, 'C-42'] as const,
    ),
  ).toEqual({ body: { card: 'C-42', signedIn: false, cookies: false }, ticket: 'T-1' })

  await page.goto('/admin/settings')
  await page.getByLabel('Sites that may use the API').fill('')
  await page.getByRole('button', { name: 'Save Changes' }).click()
  await notice(page, 'Settings saved.')
})
