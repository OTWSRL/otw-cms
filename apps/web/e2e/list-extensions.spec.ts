import { expect, test, type Page } from '@playwright/test'
import { signInAsAdmin } from './helpers'

// The Library fixture adds a sortable column, a dropdown and a search of its own to Posts.

const titles = (page: Page) => page.locator('tbody .column-title a.row-title').allTextContents()

test('a plugin’s column sorts the list, its dropdown narrows it and its search finds by its own data', async ({
  page,
}) => {
  await signInAsAdmin(page)
  for (const title of ['Ox', 'A much longer title here', 'Midsize one']) {
    await page.goto('/admin/posts/new')
    await page.getByLabel('Add title').fill(title)
    await page.getByRole('button', { name: 'Publish', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Post published.' })).toBeVisible()
  }
  const ours = (all: string[]) =>
    all.filter((title) => ['Ox', 'A much longer title here', 'Midsize one'].includes(title))

  // The column's heading sorts by the plugin's own value: longest first, then the other way.
  await page.goto('/admin/posts')
  await page.getByRole('link', { name: 'Title length' }).click()
  await expect(page).toHaveURL(/orderby=library\.length&order=desc/)
  expect(ours(await titles(page))).toEqual(['A much longer title here', 'Midsize one', 'Ox'])
  await page.getByRole('link', { name: 'Title length' }).click()
  await expect(page).toHaveURL(/order=asc/)
  expect(ours(await titles(page))).toEqual(['Ox', 'Midsize one', 'A much longer title here'])

  // The dropdown narrows the list, and keeps the plugin's sort.
  await page.getByLabel('All title lengths').selectOption('short')
  await page.getByRole('button', { name: 'Filter', exact: true }).click()
  await expect(page).toHaveURL(/f\.library\.length=short/)
  expect(ours(await titles(page))).toEqual(['Ox', 'Midsize one'])
  await expect(page.getByLabel('All title lengths')).toHaveValue('short')

  // A value the dropdown never offered narrows nothing.
  await page.goto('/admin/posts?f.library.length=nonsense')
  expect(ours(await titles(page))).toHaveLength(3)

  // The search box finds by the plugin's own data as well as by words.
  await page.goto('/admin/posts')
  await page.getByLabel('Search Posts').fill('#midsize-one')
  await page.getByRole('button', { name: 'Search Posts' }).click()
  expect(await titles(page)).toEqual(['Midsize one'])
  await page.getByLabel('Search Posts').fill('longer')
  await page.getByRole('button', { name: 'Search Posts' }).click()
  expect(await titles(page)).toEqual(['A much longer title here'])
})
