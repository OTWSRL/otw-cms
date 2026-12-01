import { expect, test, type Page } from '@playwright/test'
import { mailTo, notice, signInAsAdmin } from './helpers'

test.describe.configure({ mode: 'serial' })

const run = Date.now().toString(36)
const CLEO = {
  name: 'Cleo Reader',
  email: `cleo-${run}@example.com`,
  password: 'a long cleo password',
}

/** The account link in that email, as a path: the browser is on the test's own address. */
async function linkIn(to: string, subject: string): Promise<string> {
  const { text } = await mailTo(to, subject)
  const link = /https?:\/\/\S+\/account\/\S+\?token=[\w-]+/.exec(text)?.[0]
  expect(link, `a link in: ${text}`).toBeTruthy()
  const url = new URL(link!)
  return url.pathname + url.search
}

async function signInOnSite(page: Page, user: { email: string; password: string }) {
  await page.goto('/account')
  const form = page.getByRole('form', { name: 'Sign in' })
  await form.getByLabel('Email address').fill(user.email)
  await form.getByLabel('Password').fill(user.password)
  await form.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
}

test('an administrator opens sign-ups in Settings › General', async ({ page }) => {
  await signInAsAdmin(page)
  await page.goto('/admin/settings')
  await page.getByLabel('Anyone can register').check()
  await page.getByRole('button', { name: 'Save Changes' }).click()
  await notice(page, 'Settings saved.')
  await expect(page.getByLabel('Anyone can register')).toBeChecked()
})

test('a visitor signs up, sets a password from the email, and manages their account', async ({
  page,
}) => {
  await page.goto('/account')
  const register = page.getByRole('form', { name: 'Register' })
  await register.getByLabel('Name').fill(CLEO.name)
  await register.getByLabel('Email address').fill(CLEO.email)
  await register.getByRole('button', { name: 'Register' }).click()
  await expect(page.getByRole('status')).toHaveText(
    'Check your email for a link to set your password.',
  )

  await page.goto(await linkIn(CLEO.email, 'Set your password'))
  await expect(page.getByRole('heading', { name: 'Set your password' })).toBeVisible()
  await page.getByLabel('New password').fill(CLEO.password)
  await page.getByRole('button', { name: 'Set password' }).click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
  await expect(page.getByRole('status')).toHaveText('Your password is set, and you’re signed in.')
  await expect(page.getByText(`${CLEO.email} (confirmed)`)).toBeVisible()

  const details = page.getByRole('form', { name: 'Your details' })
  await details.getByLabel('Name').fill('Cleo S.')
  await details.getByRole('button', { name: 'Save details' }).click()
  await expect(page.getByRole('status')).toHaveText('Your details were saved.')
  await expect(page.getByText('Signed in as Cleo S.')).toBeVisible()

  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('status')).toHaveText('You are signed out.')
  await signInOnSite(page, CLEO)
})

test('a forgotten password is reset from an emailed link, which works once', async ({ page }) => {
  await page.goto('/admin/login')
  await page.getByRole('link', { name: 'Lost your password?' }).click()
  await expect(page).toHaveURL('/account/lost-password')
  await page.getByLabel('Email address').fill(CLEO.email)
  await page.getByRole('button', { name: 'Get a new password' }).click()
  await expect(page.getByRole('status')).toHaveText(
    'If an account uses that address, we’ve emailed it a link to set a new password.',
  )
  const link = await linkIn(CLEO.email, 'Password reset')
  await page.goto(link)
  await page.getByLabel('New password').fill('cleo’s second password')
  await page.getByRole('button', { name: 'Set password' }).click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
  CLEO.password = 'cleo’s second password'

  await page.goto(link)
  await expect(page.getByText('This link has expired or has already been used.')).toBeVisible()
})

test('a customer who signs in at the admin lands on their account', async ({ page }) => {
  await page.goto('/admin/login')
  await page.getByLabel('Email Address').fill(CLEO.email)
  await page.getByLabel('Password').fill(CLEO.password)
  await page.getByRole('button', { name: 'Log In' }).click()
  await expect(page).toHaveURL('/account')
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
})

test('the account lists the pages plugins add to it, and each shows the same menu', async ({
  page,
}) => {
  // Signed out, a page of the account's sends to sign in, and back.
  await page.goto('/account/loans')
  await expect(page).toHaveURL(/\/account\?next=%2Faccount%2Floans$/)
  const form = page.getByRole('form', { name: 'Sign in' })
  await form.getByLabel('Email address').fill(CLEO.email)
  await form.getByLabel('Password').fill(CLEO.password)
  await form.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL('/account/loans')
  await expect(page.getByRole('heading', { name: 'Your loans' })).toBeVisible()
  // By the name the account has now: an earlier test changed it.
  await expect(page.getByText(/^Cleo .* has nothing on loan\.$/)).toBeVisible()

  const menu = page.getByRole('navigation', { name: 'Your account' })
  await expect(menu.getByRole('link')).toHaveText(['Account', 'Loans'])
  await expect(menu.getByRole('link', { name: 'Loans' })).toHaveAttribute('aria-current', 'page')
  await menu.getByRole('link', { name: 'Account' }).click()
  await expect(page).toHaveURL('/account')
  await expect(menu.getByRole('link')).toHaveText(['Account', 'Loans'])
  await expect(menu.getByRole('link', { name: 'Account' })).toHaveAttribute('aria-current', 'page')
  await expect(menu.getByRole('link', { name: 'Loans' })).not.toHaveAttribute('aria-current')
})

test('signing in from a page’s sign-in link comes back to that page', async ({ page }) => {
  // Where a plugin page's requireUser() sends a signed-out visitor.
  await page.goto(`/account?next=${encodeURIComponent('/library?ref=account')}`)
  const form = page.getByRole('form', { name: 'Sign in' })
  await form.getByLabel('Email address').fill(CLEO.email)
  await form.getByLabel('Password').fill(CLEO.password)
  await form.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL('/library?ref=account')
})

test('an email address changes once the new one confirms it', async ({ page }) => {
  await signInOnSite(page, CLEO)
  const next = `cleo-new-${run}@example.com`
  const change = page.getByRole('form', { name: 'Change email address' })
  await change.getByLabel('New email address').fill(next)
  await change.getByLabel('Current password').fill(CLEO.password)
  await change.getByRole('button', { name: 'Send a confirmation link' }).click()
  await expect(page.getByRole('status')).toContainText(`We’ve emailed ${next} a link`)

  await page.goto(await linkIn(next, 'Confirm your new email address'))
  await expect(page.getByText(`Use ${next} as your account’s email address?`)).toBeVisible()
  await page.getByRole('button', { name: 'Confirm' }).click()
  await expect(page.getByRole('status')).toHaveText(`Your email address is now ${next}.`)
  // The old address hears of it, as WordPress tells it.
  expect((await mailTo(CLEO.email, 'Your email address was changed')).text).toContain(next)
  CLEO.email = next
})

test('administrators edit their profile, and someone else’s account', async ({ page }) => {
  await signInAsAdmin(page)
  await page.getByRole('button', { name: /^Howdy/ }).click()
  await page.getByRole('link', { name: 'Edit Profile' }).click()
  await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible()
  await page.getByLabel('Name', { exact: true }).fill('Ada A. Admin')
  await page.getByRole('button', { name: 'Update Profile' }).click()
  await notice(page, 'Profile updated.')
  await expect(page.getByRole('button', { name: 'Howdy, Ada A. Admin' })).toBeVisible()

  await page.goto('/admin/users')
  await page.getByRole('searchbox', { name: 'Search Users' }).fill(`CLEO ${run}`)
  await page.getByRole('button', { name: 'Search Users' }).click()
  await expect(page.locator('.displaying-num').first()).toHaveText('1 item')
  await page.getByRole('link', { name: `Edit ${CLEO.email}` }).click()
  await expect(page.getByRole('heading', { name: 'Edit User Cleo S.' })).toBeVisible()
  await page.getByRole('button', { name: 'Send Reset Link' }).click()
  await notice(page, `A link to set a new password is on its way to ${CLEO.email}`)
  await mailTo(CLEO.email, 'Password reset')
})
