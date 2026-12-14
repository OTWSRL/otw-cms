import { expect, test, type APIRequestContext } from '@playwright/test'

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
