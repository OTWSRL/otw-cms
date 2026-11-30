import { expect, test } from '@playwright/test'
import { signInAsAdmin } from './helpers'

// The Library fixture's Shelf box checks its shelf mark before a post is saved.

test('a save a box refuses comes back with what was typed and what to fix', async ({ page }) => {
  await signInAsAdmin(page)
  await page.goto('/admin/posts/new')
  await page.getByLabel('Add title').fill('A title I don’t want to lose')
  await page.getByLabel('Shelf mark').fill('top left')
  await page.getByRole('button', { name: 'Publish', exact: true }).click()

  await expect(
    page.getByRole('alert').filter({ hasText: 'Nothing was saved yet' }).first(),
  ).toBeVisible()
  await expect(page).toHaveURL(/\/admin\/posts\/new\?/)
  // What was typed is still there, and the box says what's wrong with its own.
  await expect(page.getByLabel('Add title')).toHaveValue('A title I don’t want to lose')
  await expect(page.getByLabel('Shelf mark')).toHaveValue('top left')
  await expect(page.getByText('A shelf mark is a letter and a number, such as A12.')).toBeVisible()

  await page.getByLabel('Shelf mark').fill('A12')
  await page.getByRole('button', { name: 'Publish', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Post published.' })).toBeVisible()
  await expect(page.getByLabel('Add title')).toHaveValue('A title I don’t want to lose')
})
