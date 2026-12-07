import { Part } from '@otwdesign/next/part'
import { ActionError, definePlugin, HttpError, type SettingPair } from '@otwdesign/sdk'
import { testBucket } from './bucket'

// The e2e tests' plugin: what a plugin can add to the site and the admin, without a business of
// its own. Fixed data, so it needs no tables. Courier (../courier) depends on it.

/** The books on the shelves. */
export const BOOKS = [
  { slug: 'middlemarch', title: 'Middlemarch', author: 'George Eliot' },
  { slug: 'the-waves', title: 'The Waves', author: 'Virginia Woolf' },
  { slug: 'ulysses', title: 'Ulysses', author: 'James Joyce' },
]

/** The books in the window as the Books screen opens: chosen there with a `PickerField`. */
export const IN_WINDOW = ['ulysses']

/** The loans: a list table with more columns than a phone shows. */
export const LOANS = [
  { id: 'L-1001', book: 'Middlemarch', borrower: 'ana@example.com', due: '2026-12-01' },
  { id: 'L-1002', book: 'The Waves', borrower: 'sam@example.com', due: '2026-12-08' },
]

declare module '@otwdesign/sdk' {
  interface Pages {
    /** The opening hours page's data, for a site that shows them its own way. */
    'library.hours': { opens: string; closes: string }
  }
  interface Parts {
    /** A book's author line. */
    'library.book.author': { author: string }
  }
  interface Settings {
    /** Closed, the library page says so. */
    'library.open': boolean
    /** The roles told when a book is overdue. */
    'library.notify_roles': readonly string[]
    /** How overdue notices leave the site: `none` or `webhook`. */
    'library.notify_via': string
    'library.notify_url': string
    /** How the webhook is signed in to: `token` or `headers`. */
    'library.notify_auth': string
    'library.notify_headers': readonly SettingPair[]
    'library.notify_body': string
    /** Keeps uploads in the tests' own storage, which takes large files from the browser. */
    'library.test_bucket': boolean
  }
  interface Capabilities {
    'library.manage_loans': true
    'library.manage_settings': true
  }
  interface Scopes {
    /** Read the loans with an API key. */
    'library.loans:read': true
  }
  interface Jobs {
    /** Does nothing, at the time it's given: what wakes the site's job runner for the tests. */
    'library.tick': Record<string, never>
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const library = definePlugin({
  id: 'library',
  version: '1.0.0',
  name: 'Library',
  icon: 'book',
  description: 'Books on the site and loans in the admin, for the e2e tests.',
  requires: { core: '^1.0.0' },
  // A table of its own, so `cms migrate` and the admin's database checks see a plugin's
  // migrations next to core's. Plain SQL: no drizzle import in a fixture.
  migrations: [
    {
      id: '0001_create_visits',
      up: async (db) => {
        await db.execute(
          'CREATE TABLE library_visits (id serial PRIMARY KEY, visited_at timestamptz NOT NULL DEFAULT now())',
        )
      },
    },
  ],
  // What "Delete Data" on the Plugins screen removes, besides what core kept for the plugin.
  uninstall: async ({ db }) => {
    await db.execute('DROP TABLE library_visits')
  },
  settings: {
    'library.open': {
      type: 'boolean',
      label: 'Open the reading room',
      description: 'Closed, the library page says so.',
      default: true,
    },
    // Every kind of field the admin's settings pages have, for the e2e tests.
    'library.notify_roles': {
      type: 'roles',
      label: 'Tell these roles',
      description: 'Who hears about an overdue book.',
      default: [],
    },
    'library.notify_via': {
      type: 'select',
      label: 'Send notices through',
      default: 'none',
      options: [
        { value: 'none', label: 'Nothing' },
        { value: 'webhook', label: 'A webhook' },
      ],
    },
    'library.notify_url': {
      type: 'text',
      label: 'Webhook URL',
      showWhen: { setting: 'library.notify_via', is: 'webhook' },
    },
    'library.notify_auth': {
      type: 'select',
      label: 'Authorization',
      default: 'token',
      options: [
        { value: 'token', label: 'A token' },
        { value: 'headers', label: 'Custom headers' },
      ],
      showWhen: { setting: 'library.notify_via', is: 'webhook' },
    },
    'library.notify_headers': {
      type: 'pairs',
      label: 'Headers',
      nameLabel: 'Header',
      maxRows: 4,
      showWhen: [
        { setting: 'library.notify_via', is: 'webhook' },
        { setting: 'library.notify_auth', is: 'headers' },
      ],
    },
    'library.notify_body': {
      type: 'text',
      label: 'Notice',
      multiline: true,
      maxLength: 1000,
      showWhen: { setting: 'library.notify_via', is: 'webhook' },
    },
    'library.test_bucket': {
      type: 'boolean',
      label: 'Keep uploads in the test bucket',
      description: 'A storage plugin’s part, for the tests: large files go straight to it.',
      default: false,
    },
  },

  setup(cms) {
    // A storage plugin's part, when the tests switch it on. Off, uploads stay on the disk, and
    // nothing here is registered: the site is as any without a storage plugin.
    if (cms.settings.get('library.test_bucket')) {
      const origin = process.env.LIBRARY_ORIGIN ?? 'http://localhost:3100'
      const bucket = testBucket(origin, cms.routes.apiUrl('/bucket'))
      cms.media.storage(bucket.storage)
      cms.routes.api(bucket.put)
    }

    // What the library keeps about a person: the loans in their name, which it keeps until the
    // books are back.
    const loansOf = (email: string) => LOANS.filter((loan) => loan.borrower === email)
    cms.privacy.exporter('loans', {
      label: 'Library',
      export: async ({ email }) => ({
        groups: [
          {
            label: 'Loans',
            items: loansOf(email).map((loan) => ({
              label: loan.id,
              fields: [
                { name: 'Book', value: loan.book },
                { name: 'Due', value: loan.due },
              ],
            })),
          },
        ],
        done: true,
      }),
    })
    cms.privacy.eraser('loans', {
      label: 'Library',
      erase: async ({ email }) => ({
        removed: 0,
        retained: loansOf(email).length,
        messages: ['A loan is kept until the book is back.'],
        done: true,
      }),
    })

    cms.auth.role('librarian', { label: 'Librarian', capabilities: ['core.access_admin'] })
    cms.auth.capability('library.manage_loans', { label: 'Manage loans', roles: ['librarian'] })
    // The loans, for a script with an API key as well as for a signed-in librarian.
    cms.auth.scope('library.loans:read', {
      label: 'Read the loans',
      capability: 'library.manage_loans',
    })
    cms.routes.api({
      method: 'GET',
      path: '/loans',
      scope: 'library.loans:read',
      handler: async (_request, context) => {
        const user = await context.user()
        if (!user || !cms.auth.can(user, 'library.manage_loans')) {
          return Response.json({ error: 'Sign in, or send an API key.' }, { status: 401 })
        }
        return Response.json({ loans: LOANS, by: context.key?.name ?? 'session' })
      },
    })
    // What the Books screen's picker asks as a librarian types: books by title or author.
    cms.routes.api({
      method: 'GET',
      path: '/book-options',
      handler: async (request, context) => {
        const user = await context.user()
        if (!user || !cms.auth.can(user, 'library.manage_loans')) {
          return Response.json({ error: 'Sign in as a librarian.' }, { status: 401 })
        }
        const typed = (new URL(request.url).searchParams.get('q') ?? '').trim().toLowerCase()
        const found =
          typed === ''
            ? []
            : BOOKS.filter((book) => `${book.title} ${book.author}`.toLowerCase().includes(typed))
        return Response.json({
          options: found.map((book) => ({
            value: book.slug,
            label: book.title,
            hint: book.author,
          })),
        })
      },
    })
    cms.auth.capability('library.manage_settings', {
      label: 'Change library settings',
      roles: ['librarian'],
    })

    // A post's page with something of the library's own beside the post: how long its title
    // is, read once, said in the page's head, and named for a page cache. The page itself is the
    // default template's, so every other post looks as it always did.
    cms.content.template<{ letters: number; size: string | null }>({
      view: 'single',
      for: 'core.post',
      load: ({ entry, searchParams }) => ({
        letters: entry.title.length,
        size: typeof searchParams.size === 'string' ? searchParams.size : null,
      }),
      metadata: ({ entry, data }) =>
        entry.slug === 'shelved'
          ? {
              openGraph: { type: 'article', title: `${entry.title} (${data.size ?? 'any size'})` },
              jsonLd: { '@type': 'Article', headline: entry.title, wordCount: data.letters },
            }
          : {},
      tags: ({ entry }) => [`library.post:${entry.id}`],
      component: async (props) => {
        const { EntryTemplate } = await import('@otwdesign/next/site')
        return <EntryTemplate {...props} />
      },
    })

    cms.routes.page({
      name: 'shelves',
      path: '/library',
      load: () => ({ open: cms.settings.get('library.open') ?? true }),
      metadata: () => ({ title: 'Library' }),
      component: ({ data }) => (
        <>
          <h1>Library</h1>
          {data.open ? (
            <ul>
              {BOOKS.map((book) => (
                <li key={book.slug}>
                  <a href={cms.routes.url('library.book', { slug: book.slug })}>{book.title}</a>
                </li>
              ))}
            </ul>
          ) : (
            <p>The reading room is closed.</p>
          )}
        </>
      ),
    })

    cms.routes.page({
      name: 'book',
      path: '/library/:slug',
      load: ({ params }) => BOOKS.find((book) => book.slug === params.slug) ?? null,
      metadata: ({ data, params }) => ({
        title: data.title,
        canonical: cms.routes.url('library.book', { slug: params.slug! }),
        openGraph: { type: 'product', title: data.title },
        jsonLd: { '@context': 'https://schema.org', '@type': 'Book', name: data.title },
      }),
      component: ({ data }) => (
        <>
          <h1>{data.title}</h1>
          {/* A part the site may replace: the test site does. */}
          <Part
            name="library.book.author"
            props={{ author: data.author }}
            fallback={({ author }) => <p>{author}</p>}
          />
        </>
      ),
    })

    // A page the site replaces whole: the test site shows the same data its own way.
    cms.routes.page({
      name: 'hours',
      path: '/library/hours',
      load: () => ({ opens: '9:00', closes: '17:00' }),
      metadata: () => ({ title: 'Opening hours' }),
      component: ({ data }) => (
        <p>
          The plugin’s hours: {data.opens} to {data.closes}
        </p>
      ),
    })

    // A page of the signed-in reader's own, listed in the menu of the account's pages. It
    // shows the same menu the account does, with itself marked.
    cms.routes.page({
      name: 'loans',
      path: '/account/loans',
      account: { label: 'Loans', order: 10 },
      load: async (context) => {
        context.personal()
        const reader = await context.requireUser()
        return { reader: reader.name || reader.email, menu: context.accountMenu() }
      },
      metadata: () => ({ title: 'Your loans', robots: { index: false } }),
      component: ({ data }) => (
        <section className="account">
          <h1>Your loans</h1>
          <nav className="account-menu" aria-label="Your account">
            <ul>
              {data.menu.map((item) => (
                <li key={item.href}>
                  <a href={item.href} aria-current={item.current ? 'page' : undefined}>
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          <p>{data.reader} has nothing on loan.</p>
        </section>
      ),
    })

    // A form a visitor posts without signing in or a script: asking the library to hold a
    // book. The action checks its own input, leaves a cookie and a message, and may be posted
    // only so often by one visitor.
    cms.routes.page({
      name: 'holds',
      path: '/library/holds',
      load: (context) => {
        context.personal()
        return { flash: context.flash, held: context.cookies.site('library_hold') ?? null }
      },
      metadata: () => ({ title: 'Holds' }),
      component: ({ data }) => (
        <>
          <h1>Holds</h1>
          {data.flash && (
            <p role={data.flash.kind === 'error' ? 'alert' : 'status'}>{data.flash.message}</p>
          )}
          <p data-held>{data.held ? `Held for you: ${data.held}` : 'Nothing is held for you.'}</p>
          <form method="post" action={cms.routes.actionUrl('hold')}>
            <label>
              Book <input name="book" />
            </label>
            <button type="submit">Hold it</button>
          </form>
        </>
      ),
    })
    cms.routes.action({
      name: 'hold',
      rateLimit: { limit: 4, windowSeconds: 3600 },
      handler: ({ form }) => {
        const asked = form.get('book')
        const book = BOOKS.find((candidate) => candidate.slug === asked)
        if (!book) throw new ActionError('Choose a book on the shelves.')
        return {
          notice: `${book.title} is held for you.`,
          cookies: [{ name: 'library_hold', value: book.slug, maxAgeSeconds: 3600 }],
        }
      },
    })
    // For pages on other sites: the opening hours any site may read, and a reservation the
    // sites listed in Settings may make, which says who by a header and never by a cookie.
    cms.routes.api({
      method: 'GET',
      path: '/hours',
      cors: { origins: 'any' },
      handler: () => Response.json({ opens: '09:00', closes: '18:00' }),
    })
    cms.routes.api({
      method: 'POST',
      path: '/reserve',
      cors: { origins: 'listed', headers: ['Library-Card'], expose: ['Library-Ticket'] },
      handler: async (request, context) =>
        Response.json(
          {
            card: request.headers.get('library-card'),
            signedIn: (await context.user()) !== null,
            cookies: request.headers.has('cookie'),
          },
          { headers: { 'library-ticket': 'T-1' } },
        ),
    })
    // Twice an hour for each visitor, whoever they say they are.
    cms.routes.api({
      method: 'GET',
      path: '/twice',
      rateLimit: { limit: 2, windowSeconds: 3600 },
      handler: () => Response.json({ ok: true }),
    })

    // A JSON API: the kernel blocks cross-site posts before it; it checks its own input.
    cms.routes.api({
      method: 'POST',
      path: '/loans',
      handler: async (request) => {
        const body: unknown = await request.json().catch(() => null)
        const slug = typeof body === 'object' && body !== null && 'book' in body ? body.book : null
        const book = BOOKS.find((candidate) => candidate.slug === slug)
        if (!book) throw new HttpError(400, 'Choose a book on the shelves')
        return Response.json({ book: book.slug }, { status: 201 })
      },
    })

    // The e2e tests' clock. A scheduled entry is published a minute or more after it's saved, at
    // the soonest; this moves its date, and the job that publishes it, to a moment from now, as
    // if the wait had passed, and has the site's own runner look then. Nothing else is touched:
    // the timer, the job and the publishing are the site's.
    cms.jobs.define('library.tick', { label: 'Nothing, on time', handler: async () => {} })
    cms.routes.api({
      method: 'POST',
      path: '/time-passes',
      handler: async (request, context) => {
        const user = await context.user()
        if (!user || !cms.auth.can(user, 'core.manage_jobs')) throw new HttpError(403, 'Not yours')
        const body: unknown = await request.json().catch(() => null)
        const id = typeof body === 'object' && body !== null && 'entry' in body ? body.entry : null
        if (typeof id !== 'string' || !UUID.test(id)) throw new HttpError(400, 'Name the entry')
        const at = new Date(Date.now() + 2000)
        // Plain SQL, as the migration above: the id and the time are checked, not typed in.
        await cms.db.execute(
          `UPDATE cms_entries SET published_at = '${at.toISOString()}'
            WHERE id = '${id}' AND status = 'scheduled'`,
        )
        await cms.db.execute(
          `UPDATE cms_jobs SET run_at = '${at.toISOString()}'
            WHERE name = 'core.publish_entry' AND status = 'pending' AND args ->> 'id' = '${id}'`,
        )
        await cms.jobs.enqueue('library.tick', {}, { at })
        return Response.json({ at: at.toISOString() })
      },
    })

    cms.slots.fill('header.nav', {
      component: () => <a href={cms.routes.url('library.shelves')}>Library</a>,
    })

    cms.slots.fill('account.sections', {
      component: () => (
        <section aria-labelledby="library-card">
          <h2 id="library-card">Library card</h2>
          <p>No books on loan.</p>
        </section>
      ),
    })
  },
})

export default library
