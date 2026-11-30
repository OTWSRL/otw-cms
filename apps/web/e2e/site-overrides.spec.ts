import { expect, test } from '@playwright/test'

// The Library fixture has a page and a part the site may replace, and this site's
// `src/cms/templates.tsx` replaces both.

test('a site shows a plugin’s page its own way, with the data the plugin loaded', async ({
  page,
}) => {
  const response = await page.goto('/library/hours')
  expect(response?.status()).toBe(200)
  await expect(page.locator('p.site-hours')).toHaveText('Open from 9:00 until 17:00')
  await expect(page.getByText('The plugin’s hours')).toHaveCount(0)
  await expect(page).toHaveTitle(/Opening hours/)
})

test('a site replaces one part of a plugin’s page and leaves the rest', async ({ page }) => {
  await page.goto('/library/middlemarch')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Middlemarch')
  await expect(page.locator('p.site-author')).toHaveText('Written by George Eliot')
})

test('a page says its address, its kind and what it is about in its head', async ({ page }) => {
  await page.goto('/library/middlemarch?utm_source=newsletter')
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    /\/library\/middlemarch$/,
  )
  await expect(page.locator('meta[property="og:type"]')).toHaveAttribute('content', 'product')
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', 'Middlemarch')
  const data = await page.locator('script[type="application/ld+json"]').textContent()
  expect(JSON.parse(data ?? '{}')).toMatchObject({ '@type': 'Book', name: 'Middlemarch' })
  // Content pages say theirs too.
  await page.goto('/?utm_source=newsletter')
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(1)
})
