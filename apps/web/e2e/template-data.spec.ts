import { expect, test } from '@playwright/test'
import { notice, signInAsAdmin } from './helpers'

// The Library fixture's template for a post reads something of its own and says it in the
// page's head; the page itself is still the default template's.

test('a content template reads its own data and adds to the page’s head', async ({ page }) => {
  await signInAsAdmin(page)
  await page.goto('/admin/posts/new')
  await page.getByLabel('Add title').fill('Shelved')
  await page.getByRole('button', { name: 'Publish', exact: true }).click()
  await notice(page, 'Post published.')

  await page.goto('/shelved?size=large&utm_source=newsletter')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Shelved')
  // The entry's own title and address stand; the template added the rest.
  await expect(page).toHaveTitle(/Shelved/)
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/shelved$/)
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute(
    'content',
    'Shelved (large)',
  )
  const data = await page.locator('script[type="application/ld+json"]').textContent()
  expect(JSON.parse(data ?? '{}')).toEqual({
    '@type': 'Article',
    headline: 'Shelved',
    wordCount: 7,
  })
})

test('a page whose template says nothing more has only the entry’s own head', async ({ page }) => {
  await signInAsAdmin(page)
  await page.goto('/admin/posts/new')
  await page.getByLabel('Add title').fill('Plain post about shelves')
  await page.getByRole('button', { name: 'Publish', exact: true }).click()
  await notice(page, 'Post published.')
  await page.goto('/plain-post-about-shelves')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Plain post about shelves')
  await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(0)
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(1)
})
