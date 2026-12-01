import { FormField, FormTable, SubmitButton } from '@otwdesign/admin-ui'
import { AdminScreen } from '../screen'
import type { ScreenContext } from './context'

const list = (labels: readonly string[]) => [...new Set(labels)].join(', ')

/**
 * WordPress's Export Personal Data and Erase Personal Data, on one screen: everything the site
 * and its plugins keep about one person, by their email address, as a file; and its erasure.
 */
export async function PersonalDataScreen({ kernel, searchParams }: ScreenContext) {
  const { exporters, erasers } = kernel.privacy.parts()

  return (
    <AdminScreen title="Personal Data" flash={kernel.readFlash(searchParams.flash)}>
      <p>
        What this site keeps about one person, found by their email address. They needn’t have an
        account: a guest’s order is kept by the address they gave.
      </p>

      <h2>Export</h2>
      <p>
        A file of everything kept about them, to send to the person who asked for it. It includes:{' '}
        {list(exporters.map((part) => part.label))}.
      </p>
      <form method="post" action={kernel.actionUrl('core', 'personal-data-export')} data-download>
        <FormTable>
          <FormField label="Email address" htmlFor="export-email">
            <input
              id="export-email"
              type="email"
              name="email"
              className="regular-text"
              autoComplete="off"
              required
            />
          </FormField>
        </FormTable>
        <SubmitButton>Download Export</SubmitButton>
      </form>

      <h2>Erase</h2>
      {erasers.length === 0 ? (
        <p>
          No active plugin keeps anything about people that it can erase. To remove someone’s
          account, delete it from Users.
        </p>
      ) : (
        <>
          <p>
            Erases what is kept about them: {list(erasers.map((part) => part.label))}. What the site
            must keep, such as a shop’s orders for its accounts, stays, and the message afterwards
            says so. This can’t be undone.
          </p>
          <form method="post" action={kernel.actionUrl('core', 'personal-data-erase')}>
            <FormTable>
              <FormField label="Email address" htmlFor="erase-email">
                <input
                  id="erase-email"
                  type="email"
                  name="email"
                  className="regular-text"
                  autoComplete="off"
                  required
                />
              </FormField>
              <FormField label="Their account">
                <label>
                  <input type="checkbox" name="account" value="delete" /> Delete their account too,
                  if they have one
                </label>
              </FormField>
              <FormField label="Confirm">
                <label>
                  <input type="checkbox" name="confirm" value="yes" required /> Erase this person’s
                  data for good
                </label>
              </FormField>
            </FormTable>
            <SubmitButton>Erase Personal Data</SubmitButton>
          </form>
        </>
      )}
    </AdminScreen>
  )
}
