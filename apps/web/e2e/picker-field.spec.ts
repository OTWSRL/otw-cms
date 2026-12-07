import { expect, test } from '@playwright/test'
import { notice, signInAsAdmin } from './helpers'

// admin-ui's PickerField in a real browser, on the Library fixture's Books screen: what is
// chosen is a ticked box, and a box to search in looks books up as a librarian types.

const OPTIONS = '/api/p/library/book-options'

test('a picker finds what is typed, takes it with the keyboard or a click, and the form sends it', async ({
  page,
}) => {
  await signInAsAdmin(page)
  await page.goto('/admin/library/books')
  const asked: string[] = []
  page.on('request', (sent) => {
    const url = new URL(sent.url())
    if (url.pathname === OPTIONS) asked.push(url.searchParams.get('q') ?? '')
  })
  const search = page.getByRole('combobox', { name: 'In the window' })
  const found = page.getByRole('listbox', { name: 'Found' })
  const window = (title: string) => page.getByRole('checkbox', { name: title })

  // As the page is made: what is chosen, ticked, and nothing asked.
  await expect(window('Ulysses James Joyce')).toBeChecked()
  await expect(search).toHaveAttribute('aria-expanded', 'false')
  await expect(found).toBeHidden()

  // Typed a letter at a time, the screen is asked once, when the typing stops.
  await search.pressSequentially('woolf', { delay: 20 })
  await expect(found.getByRole('option')).toHaveText(['The Waves Virginia Woolf'])
  expect(asked).toEqual(['woolf'])
  await expect(search).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('status').filter({ hasText: '1 result' })).toBeVisible()
  await search.press('Enter')
  await expect(window('The Waves Virginia Woolf')).toBeChecked()
  await expect(search).toHaveValue('')
  await expect(search).toBeFocused()
  await expect(found).toBeHidden()
  // The Enter that chose didn't send the form.
  await expect(page).toHaveURL('/admin/library/books')

  // What is ticked isn't offered again; the arrows move through the rest, and a click takes one.
  await search.fill('e')
  await expect(found.getByRole('option')).toHaveText(['Middlemarch George Eliot'])
  await search.press('Escape')
  await expect(found).toBeHidden()
  await search.press('ArrowDown')
  await found.getByRole('option', { name: 'Middlemarch' }).click()
  await expect(window('Middlemarch George Eliot')).toBeChecked()
  await expect(search).toBeFocused()

  await search.fill('zzz')
  await expect(page.getByRole('status').filter({ hasText: 'Nothing found.' })).toBeVisible()
  await search.fill('')

  // Taking one away is unticking it: the form sends the boxes that are ticked.
  await window('Ulysses James Joyce').uncheck()
  await page.getByRole('button', { name: 'Save the window' }).click()
  await notice(page, 'In the window: Middlemarch, The Waves.')
})

test('the route a picker searches answers staff only', async ({ request }) => {
  const stranger = await request.get(`${OPTIONS}?q=woolf`)
  expect(stranger.status()).toBe(401)
  expect(await stranger.text()).not.toContain('Waves')
})
