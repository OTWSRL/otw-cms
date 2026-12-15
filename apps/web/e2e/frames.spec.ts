import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { ADMIN, signInAsAdmin } from './helpers'

// What a browser is told about framing, read from the pages the built site serves: a rule in
// next.config is matched against the address as it was written, and replaces a header of the
// same name that a route set for itself. So these ask the server, never the list of rules.

const SANDBOX = "default-src 'none'; style-src 'unsafe-inline'; sandbox"

async function headersOf(request: APIRequestContext, path: string) {
  const response = await request.get(path, { maxRedirects: 0 })
  const headers = response.headers()
  return {
    status: response.status(),
    frame: headers['x-frame-options'],
    policy: headers['content-security-policy'],
    body: await response.text(),
  }
}

test('a page is framed by the site itself only, and keeps whatever policy it has', async ({
  request,
}) => {
  const home = await headersOf(request, '/')
  expect(home.status).toBe(200)
  expect(home.frame).toBe('SAMEORIGIN')
  // The rule for every answer says who may frame it and nothing else: a policy the site or a
  // route sets for itself isn't replaced by one of ours.
  expect(home.policy).toBeUndefined()
})

test('the account is framed by nobody, however its address is spelled', async ({ request }) => {
  const plain = await headersOf(request, '/account')
  expect(plain.status).toBe(200)
  expect(plain.body).toContain('Sign in')
  expect(plain).toMatchObject({ frame: 'DENY', policy: "frame-ancestors 'none'" })

  // The site's route decodes the address before it knows the account's pages: a letter written
  // as its code is the same page, and gets the same rule.
  const spellings = [
    '/%61ccount',
    '/acc%6Funt',
    '/acc%6funt',
    '/%61%63%63%6F%75%6E%74',
    '/%61ccount/lost-password',
    '/accoun%74/lost-password',
    '/acco%75nt/connect',
  ]
  for (const path of spellings) {
    const answer = await headersOf(request, path)
    // Only what is the account's page matters; another answer has no form to lead a click to.
    if (answer.status === 200) {
      expect(answer, path).toMatchObject({ frame: 'DENY', policy: "frame-ancestors 'none'" })
    }
  }
  const shown = await Promise.all(spellings.map((path) => headersOf(request, path)))
  // The spellings do reach the account: without that this test would hold nothing.
  expect(shown.filter((answer) => answer.status === 200).length).toBeGreaterThan(0)
})

test('the admin is framed by itself only', async ({ request }) => {
  // The sign-in screen, or on a site nobody has set up yet, the way to its set-up screen.
  for (const path of ['/admin/login', '/admin/setup', '/admin']) {
    const answer = await headersOf(request, path)
    expect([200, 307], path).toContain(answer.status)
    expect(answer, path).toMatchObject({ frame: 'SAMEORIGIN', policy: "frame-ancestors 'self'" })
  }
})

test('a route that sets a policy of its own keeps it', async ({ request }) => {
  // The sign-in provider's mark is an SVG a plugin drew: nothing in it may run.
  const mark = await headersOf(request, '/api/p/core/sign-in/courier/image')
  expect(mark.status).toBe(200)
  expect(mark.policy).toBe(SANDBOX)
  // Who may frame it is said beside the route's own policy, not in its place.
  expect(mark.frame).toBe('SAMEORIGIN')
})

test('no address is left without the rule: what isn’t a route is a page', async ({ request }) => {
  // Only /api/p/… is the API and only a stored file is an upload. Every other address under
  // those names, in any letter case, is the site's own not-found page, in the site's layout
  // with its links: framed, it would be a way to every page those links reach.
  for (const path of [
    '/api/nothing-here',
    '/api/p',
    '/API/x',
    '/Api/P/core/media',
    '/uploads',
    '/uploads/2026/12/none.png',
    '/UPLOADS/x',
    '/nothing-here',
    '/robots.txt',
  ]) {
    const answer = await headersOf(request, path)
    expect(answer.frame, `${path} (${answer.status})`).toMatch(/^(SAMEORIGIN|DENY)$/)
  }
})

test('a site’s own headers never loosen the rule, whatever their letter case, and its DENY stands', async ({
  request,
}) => {
  // next.config.ts gives these addresses headers of the site's own. Which rule wins is the
  // framework's doing, so this reads what the built site sends.
  const all = async (path: string) => {
    const response = await request.get(path, { maxRedirects: 0 })
    return response.headersArray().map(({ name, value }) => [name.toLowerCase(), value])
  }
  const of = (headers: string[][], name: string) =>
    headers.filter(([key]) => key === name).map(([, value]) => value)

  // ALLOWALL in another letter case: one X-Frame-Options arrives, and it is the CMS's. The
  // site's policy for its own page is kept as written.
  const open = await all('/own-headers/open/page')
  expect(of(open, 'x-frame-options')).toEqual(['SAMEORIGIN'])
  expect(of(open, 'content-security-policy')).toEqual(["default-src 'self' 'unsafe-inline'"])

  // DENY is stricter than the CMS's, and stays.
  expect(of(await all('/own-headers/closed/page'), 'x-frame-options')).toEqual(['DENY'])

  // A header whose name holds a part of the address still works (lower-casing the name whole
  // broke the parameter, and every page it matched answered 500).
  const shelf = await request.get('/own-headers/shelf/poetry', { maxRedirects: 0 })
  expect(shelf.status()).toBe(404)
  expect(shelf.headers()['x-shelf-poetry']).toBe('poetry')
  expect(shelf.headers()['x-frame-options']).toBe('SAMEORIGIN')

  // The site's attempt on the account and the admin changes nothing there.
  const account = await all('/account')
  expect(of(account, 'x-frame-options')).toEqual(['DENY'])
  expect(of(account, 'content-security-policy')).toEqual(["frame-ancestors 'none'"])
  const admin = await all('/admin/login')
  expect(of(admin, 'x-frame-options')).toEqual(['SAMEORIGIN'])
  expect(of(admin, 'content-security-policy')).toEqual(["frame-ancestors 'self'"])
})

// The headers above are the outer layer. What acts refuses a framed click itself: the browser
// marks a form posted inside a frame (Sec-Fetch-Dest), and no page's script can change that.
// So these post real forms inside a real frame. The frame is the site's own, which the headers
// allow: another site's frame sends the very same mark.

const REFUSAL = 'This can’t be done from inside a frame.'

/** The site's page `path`, shown in a frame on another page of the site. */
async function framed(page: Page, path: string) {
  await page.goto('/robots.txt')
  await page.evaluate((src) => {
    const frame = document.createElement('iframe')
    frame.src = src
    frame.name = 'inner'
    frame.width = '900'
    frame.height = '700'
    document.body.append(frame)
  }, path)
  return page.frameLocator('iframe[name="inner"]')
}

test('a visitor’s form posted inside a frame is refused, and does nothing', async ({ page }) => {
  const frame = await framed(page, '/library/holds')
  await expect(frame.locator('[data-held]')).toHaveText('Nothing is held for you.')
  const sent = page.waitForRequest((request) => request.method() === 'POST')
  await frame.getByLabel('Book').fill('ulysses')
  await frame.getByRole('button', { name: 'Hold it' }).click()
  // The browser's own word, which the test did not write.
  // (All of its headers: the ones a browser adds last aren't in the short list.)
  expect((await (await sent).allHeaders())['sec-fetch-dest']).toBe('iframe')
  await expect(frame.locator('body')).toContainText(REFUSAL)

  // Nothing was held. (The same form on a page of its own is visitor-forms.spec.ts's; it isn't
  // posted here, where it would count against the limit that test measures.)
  await page.goto('/library/holds')
  await expect(page.locator('[data-held]')).toHaveText('Nothing is held for you.')
})

test('signing in to the admin inside a frame is refused', async ({ page, context }) => {
  // Make sure the administrator exists, then start signed out.
  await signInAsAdmin(page)
  await context.clearCookies()

  const frame = await framed(page, '/admin/login')
  await frame.getByLabel('Email').fill(ADMIN.email)
  await frame.getByLabel('Password').fill(ADMIN.password)
  await frame.getByRole('button', { name: 'Log In' }).click()
  await expect(frame.locator('body')).toContainText(REFUSAL)
  // No session came of it.
  expect((await context.cookies()).some((cookie) => cookie.name.includes('cms_session'))).toBe(
    false,
  )
  await page.goto('/admin')
  await expect(page).toHaveURL(/\/admin\/login/)
})

test('a signed-in post that carries no browser word is refused where the site is https', async ({
  page,
  baseURL,
}) => {
  // The suite's site is plain http on localhost, where every browser sends the word: a build
  // without this refusal passed the tests above (round six's k1 F4, round seven's l1 F4). Here
  // the request says https, as a proxy in front would, and carries the session but no word.
  await signInAsAdmin(page)
  const https = new URL(baseURL!).host
  const post = (headers: Record<string, string>) =>
    page.request.post('/api/p/core/actions/account-email', {
      headers: { origin: `https://${https}`, 'x-forwarded-proto': 'https', ...headers },
      form: {},
      maxRedirects: 0,
    })
  const unmarked = await post({})
  expect(unmarked.status()).toBe(403)
  expect((await unmarked.json()).error).toContain(
    'the request came without the Sec-Fetch-Dest header',
  )
  // The same post with the word a browser's own form sends: past the door, to the form's own
  // answer (it asks for an email address).
  const marked = await post({ 'sec-fetch-dest': 'document' })
  expect(marked.status()).not.toBe(403)
})
