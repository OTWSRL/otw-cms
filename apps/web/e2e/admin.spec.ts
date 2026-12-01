import { readFileSync } from 'node:fs'
import { expect, test, type Request } from '@playwright/test'
import { ADMIN, LIBRARIAN, mainMenu, notice, openSection, signIn, submenu } from './helpers'

// One site, set up by the first test; the rest build on it.
test.describe.configure({ mode: 'serial' })

test('the first visit sets up the administrator', async ({ page }) => {
  await page.goto('/admin')
  await expect(page).toHaveURL('/admin/setup')
  await page.getByLabel('Name').fill(ADMIN.name)
  await page.getByLabel('Email').fill(ADMIN.email)
  await page.getByLabel('Password').fill(ADMIN.password)
  await page.getByRole('button', { name: 'Create administrator' }).click()

  await expect(page).toHaveURL(/\/admin\?flash=/)
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
  await notice(page, 'Your site is ready.')
  await expect(page).toHaveTitle('Dashboard · Admin · My Site')
  // cms.config.json gives no brand, so the admin goes by the CMS's own name.
  await expect(page.getByRole('contentinfo')).toContainText('Thank you for creating with OTW CMS.')

  // Setup is closed now.
  await page.goto('/admin/setup')
  await expect(page).toHaveURL('/admin')
})

test('signed-out visitors sign in and land where they were going', async ({ page }) => {
  await signIn(page, ADMIN, '/admin/library/loans')
  await expect(page).toHaveURL('/admin/library/loans')
  await expect(page.getByRole('heading', { name: 'Loans' })).toBeVisible()
})

test('a wrong password is explained on the form', async ({ page }) => {
  await signIn(page, { email: ADMIN.email, password: 'not the password' })
  // Filtered: Next's route announcer is an alert too.
  await expect(
    page.getByRole('alert').filter({ hasText: 'Incorrect email or password.' }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Log In' })).toBeVisible()
})

test('plugins deactivate and reactivate in dependency order', async ({ page }) => {
  await signIn(page, ADMIN)
  await openSection(page, 'Plugins')
  await expect(page).toHaveURL('/admin/plugins')

  // Rows are named by their first cell, the plugin's name.
  const library = page.getByRole('row', { name: /^Library/ })
  const courier = page.getByRole('row', { name: /^Courier/ })
  await expect(library).toHaveClass('active')
  await expect(library.getByRole('button', { name: 'Deactivate Library' })).toBeDisabled()
  await expect(library.getByText('Courier requires it. Deactivate that first.')).toBeVisible()

  await courier.getByRole('button', { name: 'Deactivate Courier' }).click()
  await notice(page, 'Courier deactivated.')
  await expect(courier).toHaveClass('inactive')
  await expect(library.getByRole('button', { name: 'Deactivate Library' })).toBeEnabled()
  await page.getByRole('link', { name: /^Inactive/ }).click()
  await expect(page.getByRole('row', { name: /^(Library|Courier)/ })).toHaveCount(1)

  await courier.getByRole('button', { name: 'Activate Courier' }).click()
  await notice(page, 'Courier activated.')
  // Back on the Inactive view, as WordPress returns to the filter you were on.
  await expect(page).toHaveURL(/plugin_status=inactive/)
  await expect(courier).toHaveCount(0)
  await page.getByRole('link', { name: /^All/ }).click()
  await expect(courier).toHaveClass('active')
})

test('an inactive plugin’s data is deleted after a confirmation, and it starts again from nothing', async ({
  page,
}) => {
  await signIn(page, ADMIN)
  await page.goto('/admin/plugins')
  const library = page.getByRole('row', { name: /^Library/ })
  const courier = page.getByRole('row', { name: /^Courier/ })
  // Only an inactive plugin offers it, as WordPress offers Delete.
  await expect(library.getByRole('link', { name: 'Delete Library’s data' })).toHaveCount(0)
  await courier.getByRole('button', { name: 'Deactivate Courier' }).click()
  await notice(page, 'Courier deactivated.')
  await library.getByRole('button', { name: 'Deactivate Library' }).click()
  await notice(page, 'Library deactivated.')

  await library.hover()
  await library.getByRole('link', { name: 'Delete Library’s data' }).click()
  await expect(page.getByRole('heading', { name: 'Delete Library’s data', level: 1 })).toBeVisible()
  await expect(page.getByText('What Library stored itself, such as its tables.')).toBeVisible()
  // Changed their mind: nothing happens.
  await page.getByRole('link', { name: 'No, return me to the plugin list' }).click()
  await expect(page).toHaveURL('/admin/plugins')

  await library.hover()
  await library.getByRole('link', { name: 'Delete Library’s data' }).click()
  // This site runs under a supervisor, so the plugin's package could go too: not here.
  await expect(
    page.getByRole('button', { name: 'Yes, delete this data and remove the plugin' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Delete only its data' }).click()
  await notice(page, 'Library’s data was deleted.')
  await expect(page).toHaveURL(/\/admin\/plugins/)
  await expect(library).toHaveClass('inactive')

  // Activated again, it makes its table again, and the plugin that needs it can come back.
  await library.getByRole('button', { name: 'Activate Library' }).click()
  await notice(page, 'Library activated.')
  await courier.getByRole('button', { name: 'Activate Courier' }).click()
  await notice(page, 'Courier activated.')
  expect((await page.goto('/library'))?.status()).toBe(200)
})

test('settings saved in the admin change the site', async ({ page }) => {
  await signIn(page, ADMIN)
  await openSection(page, 'Settings')
  await expect(page).toHaveURL('/admin/settings')
  await expect(submenu(page, 'Settings').getByRole('link', { name: 'General' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(page).toHaveTitle('General settings · Admin · My Site')

  const site = page.getByRole('region', { name: 'Site' })
  await site.getByLabel('Site title').fill('Ada’s Library')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await notice(page, 'Settings saved.')

  await page.goto('/library')
  await expect(page.getByRole('link', { name: 'Ada’s Library' })).toBeVisible()
  await expect(page).toHaveTitle('Library · Ada’s Library')

  // Restore the default so the other specs see the usual title.
  await page.goto('/admin/settings')
  await site.getByLabel('Site title').fill('')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await notice(page, 'Settings saved.')
  await expect(site.getByLabel('Site title')).toHaveValue('My Site')
})

test('plugins add pages under Settings and sections to each other’s pages', async ({ page }) => {
  await signIn(page, ADMIN)
  await openSection(page, 'Settings')
  const settings = submenu(page, 'Settings')
  await expect(settings.getByRole('link')).toHaveText([
    'General',
    'Reading',
    'Media',
    'Webhooks',
    'Library',
    'Mail to files',
  ])
  await settings.getByRole('link', { name: 'Library' }).click()
  await expect(page).toHaveURL('/admin/library/settings')
  await expect(page).toHaveTitle('Library settings · Admin · My Site')
  await expect(settings.getByRole('link', { name: 'Library' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(settings.getByRole('link', { name: 'General' })).not.toHaveAttribute('aria-current')

  // Courier's section sits on the Library's page; its key comes from the server environment.
  await expect(page.getByRole('region', { name: 'Courier' }).getByText('Not set')).toHaveCount(1)

  const open = page
    .getByRole('region', { name: 'Reading room' })
    .getByLabel('Open the reading room')
  await open.uncheck()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await notice(page, 'Settings saved.')
  await page.goto('/library')
  await expect(page.getByText('The reading room is closed.')).toBeVisible()

  await page.goto('/admin/library/settings')
  await open.check()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await notice(page, 'Settings saved.')
  await page.goto('/library')
  await expect(page.getByRole('link', { name: 'Middlemarch' })).toBeVisible()
})

test('the dashboard shows plugin widgets and notices', async ({ page }) => {
  await signIn(page, ADMIN)
  await expect(page.getByRole('region', { name: 'Loans' })).toContainText('2 books on loan')

  // The e2e server has no Courier key, so Courier says what to set.
  const courier = page.getByText('Courier is active, but deliveries are off')
  await expect(courier).toContainText('until COURIER_API_KEY is set on the server.')
  await courier.getByRole('link', { name: 'Library settings' }).click()
  await expect(page).toHaveURL('/admin/library/settings')
})

test('a screen asks the server for nothing more until a link is clicked', async ({ page }) => {
  // Next.js would fetch every link in view ahead of a click, a request each: the menu alone has
  // more than a dozen, on every screen and after every save.
  const asked: Request[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).searchParams.has('_rsc')) asked.push(request)
  })
  await signIn(page, ADMIN, '/admin/settings')
  await expect(page.getByRole('heading', { name: 'General settings' })).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(asked).toEqual([])

  // A click still shows the next screen without loading the whole page again: one request.
  await openSection(page, 'Users')
  await expect(page.getByRole('heading', { name: 'Users', level: 1 })).toBeVisible()
  // The same document, so there's no load to wait for: a moment for the new screen's links to
  // ask, if they were going to.
  await page.waitForTimeout(750)
  expect(asked.map((request) => new URL(request.url()).pathname)).toEqual(['/admin/users'])
  // The screen alone: the bar and the menu are the layout's, drawn once with the page. Asked
  // again as the browser asked it: a page can't always read back what its router fetched.
  const click = asked[0]!
  const headers = Object.fromEntries(
    Object.entries(await click.allHeaders()).filter(
      ([name]) => name === 'rsc' || name.startsWith('next-'),
    ),
  )
  const answer = await (await page.request.get(click.url(), { headers })).text()
  expect(answer).toContain(ADMIN.email)
  expect(answer).not.toContain('Installed Plugins')
  expect(answer).not.toContain('Howdy')
  // The menu still follows: Users is now the current section.
  await expect(mainMenu(page).getByRole('link', { name: 'All Users' })).toHaveAttribute(
    'aria-current',
    'page',
  )
})

test('a plugin’s tabs open the next screen as the menu does, without loading the page', async ({
  page,
}) => {
  await signIn(page, ADMIN, '/admin/library/loans')
  await expect(page).toHaveURL('/admin/library/loans')
  const tabs = page.getByRole('navigation', { name: 'Library' })
  await expect(tabs.getByRole('link', { name: 'Loans' })).toHaveAttribute('aria-current', 'page')
  await page.evaluate(() => Object.assign(window, { kept: true }))
  const asked: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (request.resourceType() === 'document') asked.push(`page ${url.pathname}`)
    else if (url.searchParams.has('_rsc')) asked.push(url.pathname)
  })

  await tabs.getByRole('link', { name: 'Books' }).click()
  await expect(page).toHaveURL('/admin/library/books')
  await expect(page.getByRole('table', { name: 'Books' })).toBeVisible()
  await expect(tabs.getByRole('link', { name: 'Books' })).toHaveAttribute('aria-current', 'page')
  // The same page, so the same window: only the screen was asked for.
  expect(await page.evaluate(() => (window as { kept?: boolean }).kept)).toBe(true)
  expect(asked).toEqual(['/admin/library/books'])
})

test('a session that ends while the admin is open leads to sign-in, without the admin around it', async ({
  page,
  context,
}) => {
  await signIn(page, ADMIN, '/admin/settings')
  await expect(page.getByRole('heading', { name: 'General settings' })).toBeVisible()
  await context.clearCookies()
  await openSection(page, 'Users')
  await expect(page).toHaveURL('/admin/login?next=%2Fadmin%2Fusers')
  await expect(page.getByRole('button', { name: 'Log In' })).toBeVisible()
  await expect(mainMenu(page)).toHaveCount(0)
  await expect(page.getByText(/^Howdy/)).toHaveCount(0)

  await page.getByLabel('Email').fill(ADMIN.email)
  await page.getByLabel('Password').fill(ADMIN.password)
  await page.getByRole('button', { name: 'Log In' }).click()
  await expect(page).toHaveURL('/admin/users')
  await expect(mainMenu(page)).toBeVisible()
})

test('a plugin’s role reaches its own screens but not the site’s settings or plugins', async ({
  page,
  browser,
}) => {
  await signIn(page, ADMIN)
  await openSection(page, 'Users')
  await page.getByRole('link', { name: 'Add User' }).first().click()
  await expect(page).toHaveURL('/admin/users/new')
  await page.getByLabel('Email').fill(LIBRARIAN.email)
  await page.getByLabel('Role').selectOption({ label: 'Librarian' })
  await page.getByLabel('Password').fill(LIBRARIAN.password)
  await page.getByRole('button', { name: 'Add User' }).click()
  await expect(page).toHaveURL(/\/admin\/users\?flash=/)
  await notice(page, `Added ${LIBRARIAN.email}.`)
  await expect(page.getByRole('row', { name: new RegExp(LIBRARIAN.email) })).toContainText(
    'Librarian',
  )
  await submenu(page, 'Users').getByRole('link', { name: 'Roles' }).click()
  await expect(page.getByRole('row', { name: /^Librarian/ })).toContainText(
    'Change library settings',
  )

  const librarian = await browser.newPage()
  await signIn(librarian, LIBRARIAN)
  await expect(mainMenu(librarian).getByRole('link', { name: 'Plugins' })).toHaveCount(0)
  // Library settings is the only settings page a librarian may open, so Settings goes straight
  // to it, without a submenu, as WordPress shows none for a single page.
  await openSection(librarian, 'Settings')
  await expect(librarian).toHaveURL('/admin/library/settings')
  await expect(submenu(librarian, 'Settings')).toHaveCount(0)
  // Only people who can change the server's environment are told about missing keys.
  await expect(librarian.getByText('Courier is active')).toHaveCount(0)
  await openSection(librarian, 'Library')
  await submenu(librarian, 'Library').getByRole('link', { name: 'Books' }).click()
  await expect(librarian.getByRole('row', { name: /^Middlemarch/ })).toContainText('George Eliot')

  expect((await librarian.goto('/admin/settings'))?.status()).toBe(403)
  const forbidden = await librarian.goto('/admin/plugins')
  expect(forbidden?.status()).toBe(403)
  await expect(
    librarian.getByRole('heading', { name: 'Sorry, you are not allowed to access this page.' }),
  ).toBeVisible()
  // Inside the admin, as one of its screens: the menu takes them somewhere they may go.
  await expect(mainMenu(librarian).getByRole('link', { name: 'Library' })).toBeVisible()
  await expect(librarian.getByRole('main')).toHaveCount(1)
})

test('an administrator deletes a user after being asked, and gives their post to someone', async ({
  page,
  browser,
}) => {
  const temp = { email: 'tess@example.com', password: 'a temporary e2e password' }
  await signIn(page, ADMIN)
  await page.goto('/admin/users/new')
  await page.getByLabel('Email').fill(temp.email)
  await page.getByLabel('Role').selectOption({ label: 'Author' })
  await page.getByLabel('Password').fill(temp.password)
  await page.getByRole('button', { name: 'Add User' }).click()
  await notice(page, `Added ${temp.email}.`)

  const theirs = await browser.newPage()
  await signIn(theirs, temp)
  await theirs.goto('/admin/posts/new')
  await theirs.getByLabel('Add title').fill('Written by Tess')
  await theirs.getByRole('button', { name: 'Publish', exact: true }).click()
  await notice(theirs, 'Post published.')

  // Nobody deletes their own account: the list offers it for others only.
  await page.goto('/admin/users')
  await expect(page.getByRole('link', { name: `Delete ${ADMIN.email}` })).toHaveCount(0)
  await page
    .getByRole('row', { name: new RegExp(temp.email) })
    .getByRole('checkbox')
    .check()
  await page.getByRole('button', { name: 'Delete', exact: true }).first().click()
  await expect(page).toHaveURL(/\/admin\/users\/delete\?/)
  await expect(page.getByRole('heading', { name: 'Delete User' })).toBeVisible()
  await expect(page.getByRole('listitem').filter({ hasText: temp.email })).toBeVisible()

  // Opening the screen deletes nothing.
  await page.getByRole('link', { name: 'Cancel' }).click()
  await expect(page.getByRole('row', { name: new RegExp(temp.email) })).toBeVisible()

  // A row's actions show when the row is pointed at, as in WordPress.
  await page.getByRole('row', { name: new RegExp(temp.email) }).hover()
  await page.getByRole('link', { name: `Delete ${temp.email}` }).click()
  await page.getByRole('radio', { name: 'Attribute it to' }).check()
  await expect(page.getByLabel('The email address of the user to attribute it to')).toHaveValue(
    ADMIN.email,
  )
  await page.getByRole('button', { name: 'Confirm Deletion' }).click()
  await notice(page, 'User deleted.')
  await expect(page.getByRole('row', { name: new RegExp(temp.email) })).toHaveCount(0)

  // Their session went with the account, and the post is the administrator's now.
  await theirs.goto('/admin')
  await expect(theirs).toHaveURL(/\/admin\/login/)
  await page.goto('/admin/posts')
  await expect(page.getByRole('row', { name: /Written by Tess/ })).toContainText(ADMIN.name)
})

test('an administrator downloads what the site keeps about a person, and erases it', async ({
  page,
}) => {
  await signIn(page, ADMIN)
  await openSection(page, 'Users')
  await submenu(page, 'Users').getByRole('link', { name: 'Personal Data' }).click()
  await expect(page.getByRole('heading', { name: 'Personal Data', level: 1 })).toBeVisible()
  await expect(page.getByText('It includes: Account, Library.')).toBeVisible()

  // The export is a file; the screen stays where it is.
  const exportForm = page.locator('form[data-download]')
  await exportForm.getByLabel('Email address').fill('ana@example.com')
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    exportForm.getByRole('button', { name: 'Download Export' }).click(),
  ])
  expect(download.suggestedFilename()).toMatch(/^personal-data-\d{4}-\d{2}-\d{2}\.json$/)
  const file = JSON.parse(readFileSync(await download.path(), 'utf8')) as {
    email: string
    account: boolean
    parts: { label: string; groups: { label: string; items: { label?: string }[] }[] }[]
  }
  expect(file).toMatchObject({ email: 'ana@example.com', account: false })
  expect(file.parts).toMatchObject([
    { label: 'Library', groups: [{ label: 'Loans', items: [{ label: 'L-1001' }] }] },
  ])
  await expect(page).toHaveURL('/admin/users/personal-data')

  // Erasing asks for the box to be ticked, and says what was kept and why.
  const eraseForm = page.locator('form').filter({ hasText: 'Erase this person’s data for good' })
  await eraseForm.getByLabel('Email address').fill('ana@example.com')
  await eraseForm.getByLabel('Erase this person’s data for good').check()
  await eraseForm.getByRole('button', { name: 'Erase Personal Data' }).click()
  await notice(
    page,
    'Erased 0 items about ana@example.com. 1 item was kept. A loan is kept until the book is back.',
  )
})

test('an administrator makes an API key, a script uses it, and revoking ends it', async ({
  page,
  request,
}) => {
  await signIn(page, ADMIN)
  await openSection(page, 'Users')
  await submenu(page, 'Users').getByRole('link', { name: 'API Keys' }).click()
  await expect(page.getByRole('heading', { name: 'API Keys', level: 1 })).toBeVisible()
  await expect(page.getByText('You have no keys.')).toBeVisible()

  await page.getByLabel('Name').fill('Stock sync')
  await page.getByLabel('Read the loans').check()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Create Key' }).click(),
  ])
  expect(download.suggestedFilename()).toBe('api-key-stock-sync.txt')
  const key = /^otw_[A-Za-z0-9_-]{43}$/m.exec(readFileSync(await download.path(), 'utf8'))![0]
  // The key is in the file and nowhere on the page or in its address.
  expect(page.url()).not.toContain('otw_')
  await page.reload()
  const row = page.getByRole('row', { name: /Stock sync/ })
  await expect(row).toContainText(`${key.slice(0, 12)}…`)
  await expect(row).toContainText('Read the loans')
  expect(await page.content()).not.toContain(key.slice(12))

  // A script with no session: the key alone opens the loans, and nothing opens without it.
  const loans = '/api/p/library/loans'
  expect((await request.get(loans)).status()).toBe(401)
  const answered = await request.get(loans, { headers: { authorization: `Bearer ${key}` } })
  expect(answered.status()).toBe(200)
  const body = (await answered.json()) as { by: string; loans: { id: string }[] }
  expect(body.by).toBe('Stock sync')
  expect(body.loans.map((loan) => loan.id)).toContain('L-1001')
  const wrong = await request.get(loans, {
    headers: { authorization: `Bearer otw_${'a'.repeat(43)}` },
  })
  expect(wrong.status()).toBe(401)

  await row.hover()
  await row.getByRole('button', { name: 'Revoke Stock sync' }).click()
  await notice(page, 'Key revoked. It stopped working at once.')
  await expect(page.getByText('You have no keys.')).toBeVisible()
  expect((await request.get(loans, { headers: { authorization: `Bearer ${key}` } })).status()).toBe(
    401,
  )
})

test('signing out ends the session', async ({ page }) => {
  await signIn(page, ADMIN)
  await page.getByRole('button', { name: /^Howdy, Ada Admin/ }).click()
  await page.getByRole('button', { name: 'Log Out' }).click()
  await notice(page, 'You are signed out.')
  await page.goto('/admin')
  await expect(page).toHaveURL(/\/admin\/login\?next=%2Fadmin$/)
})

test('admin forms reject cross-site posts', async ({ request }) => {
  const response = await request.post('/api/p/core/actions/create-user', {
    headers: { origin: 'https://evil.test' },
    form: { email: 'evil@evil.test', role: 'administrator', password: 'whatever whatever' },
  })
  expect(response.status()).toBe(403)
})
