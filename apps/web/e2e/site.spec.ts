import { expect, test, type Browser, type Page } from '@playwright/test'
import { notice, signInAsAdmin } from './helpers'

// One site; each test builds on what the ones before published.
test.describe.configure({ mode: 'serial' })

/** A signed-out visitor, in a browser context of their own. */
async function visitor(browser: Browser): Promise<Page> {
  return (await browser.newContext()).newPage()
}

/** Publishes an entry from Add New and returns its permalink, as the edit screen shows it. */
async function publish(
  page: Page,
  type: 'posts' | 'pages',
  title: string,
  extra?: () => Promise<unknown>,
  message = `${type === 'posts' ? 'Post' : 'Page'} published.`,
) {
  await page.goto(`/admin/${type}/new`)
  await page.getByLabel('Add title').fill(title)
  await extra?.()
  await page.getByRole('button', { name: 'Publish', exact: true }).click()
  await notice(page, message)
  return page.locator('.entry-permalink a').getAttribute('href')
}

test('published pages and posts are on the site, at their paths', async ({ page, browser }) => {
  await signInAsAdmin(page)
  await page.goto('/admin/posts/categories')
  await page.getByLabel('Name', { exact: true }).fill('Markets')
  await page.getByRole('button', { name: 'Add New Category' }).click()
  await notice(page, 'Category added.')

  await publish(page, 'pages', 'Visit us')
  const times = await publish(page, 'pages', 'Opening times', () =>
    page.getByLabel('Parent').selectOption({ label: 'Visit us' }),
  )
  expect(times).toBe('/visit-us/opening-times')
  const market = await publish(page, 'posts', 'Market day', async () => {
    await page.getByRole('textbox', { name: /content$/ }).click()
    await page.keyboard.type('Stalls from nine.')
    await page.getByRole('checkbox', { name: 'Markets' }).check()
  })
  expect(market).toBe('/market-day')

  const guest = await visitor(browser)
  await guest.goto('/visit-us/opening-times')
  await expect(guest.getByRole('heading', { level: 1 })).toHaveText('Opening times')
  await guest.goto('/market-day')
  await expect(guest.getByRole('heading', { level: 1 })).toHaveText('Market day')
  await expect(guest.getByText('Stalls from nine.')).toBeVisible()
  await guest.getByRole('link', { name: 'Markets' }).click()
  await expect(guest).toHaveURL('/category/markets')
  await expect(guest.getByRole('heading', { level: 1 })).toHaveText('Markets')
  await expect(guest.getByRole('link', { name: 'Market day' })).toBeVisible()
  // The home page lists the latest posts.
  await guest.goto('/')
  await expect(guest.getByRole('link', { name: 'Market day' })).toBeVisible()
  expect((await guest.goto('/no-such-page'))?.status()).toBe(404)
})

test('drafts show only in preview, and private posts only to those who may read them', async ({
  page,
  browser,
}) => {
  await signInAsAdmin(page)
  await page.goto('/admin/posts/new')
  await page.getByLabel('Add title').fill('Secret plans')
  await page.getByRole('button', { name: 'Save Draft' }).click()
  await notice(page, 'Post draft updated.')
  const preview = (await page.getByRole('link', { name: 'Preview' }).getAttribute('href'))!
  expect(preview).toMatch(/^\/\?preview=[0-9a-f-]{36}$/)
  await page.goto(preview)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Secret plans')
  await expect(page.getByRole('note')).toContainText('visitors can’t see this post')

  const guest = await visitor(browser)
  expect((await guest.goto(preview))?.status()).toBe(404)

  const members = await publish(
    page,
    'posts',
    'Members only',
    () => page.getByRole('radio', { name: 'Private' }).check(),
    'Post published privately.',
  )
  expect((await guest.goto(members!))?.status()).toBe(404)
  await page.goto(members!)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Members only')
})

test('Settings › Reading makes the homepage a page, with the posts on another', async ({
  page,
  browser,
}) => {
  await signInAsAdmin(page)
  await publish(page, 'pages', 'Welcome home')
  await publish(page, 'pages', 'News')
  await page.goto('/admin/settings/reading')
  await page
    .getByLabel('Your homepage displays')
    .selectOption({ label: 'A static page (choose below)' })
  await page.getByLabel('Homepage', { exact: true }).selectOption({ label: 'Welcome home' })
  await page.getByLabel('Posts page').selectOption({ label: 'News' })
  await page.getByRole('button', { name: 'Save Changes' }).click()
  await notice(page, 'Settings saved.')

  const guest = await visitor(browser)
  await guest.goto('/')
  await expect(guest.getByRole('heading', { level: 1 })).toHaveText('Welcome home')
  await guest.goto('/news')
  await expect(guest.getByRole('heading', { level: 1 })).toHaveText('News')
  await expect(guest.getByRole('link', { name: 'Market day' })).toBeVisible()

  // Back to the latest posts, for the specs that follow.
  await page.getByLabel('Your homepage displays').selectOption({ label: 'Your latest posts' })
  await page.getByRole('button', { name: 'Save Changes' }).click()
  await notice(page, 'Settings saved.')
})

test('a page view asks the server for the page and nothing ahead of a click', async ({
  browser,
}) => {
  // The header's links would each be fetched ahead, on every page view of every visitor.
  const page = await visitor(browser)
  const asked: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).searchParams.has('_rsc')) asked.push(request.url())
  })
  await page.goto('/library')
  await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(asked).toEqual([])
})

test('the site’s pages and the admin, on one server, each keep their own part', async ({
  page,
}) => {
  // Next shares the CMS's modules between them: whichever loaded its site module last must not
  // take the other's templates or admin entries. Back and forth, so one of them always loads last.
  await signInAsAdmin(page)
  for (let round = 0; round < 2; round++) {
    await page.goto('/account')
    await expect(page.getByText('Members’ area')).toBeVisible()
    await page.goto('/admin/library/loans')
    await expect(page.getByRole('heading', { name: 'Loans' })).toBeVisible()
  }
})

test('robots.txt names the sitemap, and every address the sitemap lists is a page', async ({
  request,
  baseURL,
}) => {
  const robots = await request.get('/robots.txt')
  expect(robots.status()).toBe(200)
  const rules = await robots.text()
  expect(rules).toContain('Disallow: /admin')
  expect(rules).toContain(`Sitemap: ${baseURL}/sitemap.xml`)

  const listed = async (url: string) => {
    const response = await request.get(url)
    expect(response.status(), url).toBe(200)
    expect(response.headers()['content-type']).toContain('application/xml')
    return [...(await response.text()).matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1]!)
  }
  const files = await listed('/sitemap.xml')
  expect(files).toContain(`${baseURL}/sitemaps/pages.xml`)
  expect(files).toContain(`${baseURL}/sitemaps/content/core.page/all.xml`)
  const addresses = (await Promise.all(files.map(listed))).flat()
  expect(addresses).toContain(`${baseURL}/`)
  expect(addresses).toContain(`${baseURL}/visit-us/opening-times`)
  // Nothing of the admin, and nothing that isn't there for a visitor.
  expect(addresses.filter((address) => address.includes('/admin'))).toEqual([])
  for (const address of addresses) {
    expect((await request.get(address)).status(), address).toBe(200)
  }
  expect((await request.get('/sitemaps/content/core.post/zz.xml')).status()).toBe(404)
  expect((await request.get('/sitemaps/users/all.xml')).status()).toBe(404)
})
