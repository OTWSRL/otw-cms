import {
  FormField,
  FormTable,
  ListTable,
  PickerField,
  Postbox,
  SubmitButton,
  Tabs,
} from '@otwdesign/admin-ui'
import { defineAdmin } from '@otwdesign/sdk'
import { sql } from 'drizzle-orm'
import library, { BOOKS, IN_WINDOW, LOANS } from './index'

// The Library's admin: a section of two screens, Settings › Library, and a dashboard widget.
export default defineAdmin(library, (cms) => {
  // Each screen also has tabs to the other, as a plugin with one menu link would.
  const tabs = (current: 'loans' | 'books') => (
    <Tabs
      label="Library"
      tabs={[
        { label: 'Loans', href: cms.admin.url('library.loans'), current: current === 'loans' },
        { label: 'Books', href: cms.admin.url('library.books'), current: current === 'books' },
      ]}
    />
  )

  // What a plugin adds to a content type's list from its own data: a column that sorts, a
  // dropdown that narrows, and a search of its own. Here the data is the title's length and the
  // slug, so the fixture needs no table for it.
  cms.admin.column('core.post', {
    name: 'length',
    label: 'Title length',
    render: (entry) => String(entry.title.length),
    sort: { by: sql`length(cms_entries.title)`, first: 'desc' },
  })
  cms.admin.listFilter('core.post', {
    name: 'length',
    label: 'All title lengths',
    options: () => [
      { value: 'short', label: 'Short titles' },
      { value: 'long', label: 'Long titles' },
    ],
    where: (value) =>
      value === 'short'
        ? sql`length(cms_entries.title) < ${12}`
        : value === 'long'
          ? sql`length(cms_entries.title) >= ${12}`
          : null,
  })
  // A box that checks what it's given before the post is saved, and shows it again with what's
  // wrong when the check fails.
  cms.admin.metaBox('core.post', {
    name: 'shelf',
    title: 'Shelf',
    context: 'side',
    component: ({ errors, submitted }) => {
      const typed = submitted?.get('library.shelf')
      return (
        <p>
          <label htmlFor="library-shelf">Shelf mark</label>
          <input
            id="library-shelf"
            name="library.shelf"
            defaultValue={typeof typed === 'string' ? typed : ''}
            aria-describedby={errors?.['library.shelf'] ? 'library-shelf-error' : undefined}
          />
          {errors?.['library.shelf'] && (
            <span id="library-shelf-error" className="description" role="alert">
              {errors['library.shelf']}
            </span>
          )}
        </p>
      )
    },
    validate: ({ form }) => {
      const mark = String(form.get('library.shelf') ?? '')
      return mark === '' || /^[A-Z]\d+$/.test(mark)
        ? null
        : { 'library.shelf': 'A shelf mark is a letter and a number, such as A12.' }
    },
  })

  cms.admin.listSearch('core.post', {
    name: 'slug',
    // "#a-slug" finds the post with exactly that slug.
    find: (text) => (text.startsWith('#') ? sql`cms_entries.slug = ${text.slice(1)}` : null),
  })

  cms.admin.page({
    name: 'loans',
    path: '/loans',
    title: 'Loans',
    capability: 'library.manage_loans',
    menu: { label: 'Loans', order: 10 },
    component: () => (
      <>
        {tabs('loans')}
        <ListTable
          caption="Loans"
          rows={LOANS}
          rowKey={(loan) => loan.id}
          empty="No books on loan."
          columns={[
            {
              key: 'loan',
              label: 'Loan',
              render: (loan) => (
                <strong>
                  <a href={cms.admin.url('library.books')}>{loan.id}</a>
                </strong>
              ),
            },
            { key: 'book', label: 'Book', render: (loan) => loan.book },
            { key: 'borrower', label: 'Borrower', render: (loan) => loan.borrower },
            { key: 'due', label: 'Due', render: (loan) => loan.due },
          ]}
        />
      </>
    ),
  })

  cms.admin.page({
    name: 'books',
    path: '/books',
    title: 'Books',
    capability: 'library.manage_loans',
    menu: { label: 'Books', order: 20 },
    component: () => (
      <>
        {tabs('books')}
        <ListTable
          caption="Books"
          rows={BOOKS}
          rowKey={(book) => book.slug}
          empty="No books."
          columns={[
            { key: 'title', label: 'Title', render: (book) => <strong>{book.title}</strong> },
            { key: 'author', label: 'Author', render: (book) => book.author },
          ]}
        />
        {/* A field that chooses among more than a form could list: admin-ui's PickerField. */}
        <form method="post" action={cms.admin.actionUrl('window')}>
          <FormTable>
            <FormField label="In the window" htmlFor="library-window">
              <PickerField
                id="library-window"
                name="books"
                chosen={BOOKS.filter((book) => IN_WINDOW.includes(book.slug)).map((book) => ({
                  value: book.slug,
                  label: book.title,
                  hint: book.author,
                }))}
                searchUrl={cms.routes.apiUrl('/book-options')}
                placeholder="Find a book"
              />
            </FormField>
          </FormTable>
          <SubmitButton>Save the window</SubmitButton>
        </form>
      </>
    ),
  })
  // Says back what the form sent: the fixture keeps nothing.
  cms.admin.action({
    name: 'window',
    capability: 'library.manage_loans',
    handler: async ({ form }) => {
      const titles = BOOKS.filter((book) => form.getAll('books').includes(book.slug)).map(
        (book) => book.title,
      )
      return {
        redirect: cms.admin.url('library.books'),
        notice: `In the window: ${titles.join(', ') || 'nothing'}.`,
      }
    },
  })

  // Settings › Library, which Courier adds its section to.
  cms.admin.settingsPage({
    name: 'settings',
    path: '/settings',
    title: 'Library settings',
    capability: 'library.manage_settings',
    menu: { label: 'Library' },
  })
  cms.admin.settingsSection({
    name: 'reading-room',
    page: 'library.settings',
    title: 'Reading room',
    fields: ['library.open'],
  })
  cms.admin.settingsSection({
    name: 'storage',
    page: 'library.settings',
    title: 'Storage',
    order: 30,
    fields: ['library.test_bucket'],
  })
  cms.admin.settingsSection({
    name: 'notices',
    page: 'library.settings',
    title: 'Overdue notices',
    order: 20,
    fields: [
      'library.notify_roles',
      'library.notify_via',
      'library.notify_url',
      'library.notify_auth',
      'library.notify_headers',
      'library.notify_body',
    ],
    link: { label: 'See the books', url: cms.admin.url('/books') },
  })

  cms.slots.fill('admin.dashboard', {
    component: ({ user }) =>
      cms.auth.can(user, 'library.manage_loans') ? (
        <Postbox id="library-widget" title="Loans">
          <p>
            <a href={cms.admin.url('library.loans')}>{LOANS.length} books on loan</a>
          </p>
        </Postbox>
      ) : null,
  })
})
