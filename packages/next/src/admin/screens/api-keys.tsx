import { FormButton, FormField, FormTable, ListTable, SubmitButton } from '@otwdesign/admin-ui'
import { entryMatchesNobody } from '@otwdesign/core'
import type { ApiKey } from '@otwdesign/sdk'
import { AdminScreen } from '../screen'
import type { ScreenContext } from './context'

const day = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null)

/**
 * How long a key goes on working, in words. A key made before 1.26.0 may be limited to this
 * server or a private network: no caller is taken to come from there any more, so a key
 * whose every entry takes in only such addresses works from nowhere, and is said to. The
 * same matcher decides as the door's list does (`entryMatchesNobody()`).
 */
export function works(key: ApiKey, now: number = Date.now()): string {
  if (key.expiresAt && key.expiresAt.getTime() <= now) return 'Expired'
  if (key.allowedAddresses.length > 0 && key.allowedAddresses.every(entryMatchesNobody)) {
    return 'From nowhere: its list names only addresses that aren’t the internet’s (this server, private networks, documentation and other kept ranges), which no list takes any more. Make a key without a list for a caller on the server.'
  }
  return key.expiresAt ? `Until ${day(key.expiresAt)}` : 'Until revoked'
}

/** A key's list as it is shown: an entry that no caller matches any more is marked. */
export function from(key: ApiKey): string {
  if (key.allowedAddresses.length === 0) return 'Anywhere'
  return key.allowedAddresses
    .map((entry) =>
      entryMatchesNobody(entry) ? `${entry} (not the internet’s: no longer taken)` : entry,
    )
    .join(', ')
}

/**
 * A user's API keys: what scripts and other servers use to act as them, within what each key
 * was allowed. A new key is handed over once, as a file; the site keeps only its hash.
 */
export async function ApiKeysScreen({ kernel, user: me, searchParams }: ScreenContext) {
  const scopes = kernel.apiKeys.givable(me)
  const labels = new Map(
    kernel.apiKeys.scopes().map((scope) => [scope.name as string, scope.label]),
  )
  const mine = (await kernel.apiKeys.list(me.id)).filter((key) => !key.revokedAt)
  const others = kernel.can(me, 'core.manage_users') ? await kernel.apiKeys.others(me.id) : []
  const owners = new Map(
    (await kernel.auth.getUsers(others.map((key) => key.userId))).map((user) => [user.id, user]),
  )
  const columns = [
    {
      key: 'name',
      label: 'Name',
      render: (key: ApiKey) => <strong>{key.name}</strong>,
    },
    {
      key: 'prefix',
      label: 'Starts with',
      render: (key: ApiKey) => <code>{key.prefix}…</code>,
    },
    {
      key: 'scopes',
      label: 'May',
      render: (key: ApiKey) => key.scopes.map((scope) => labels.get(scope) ?? scope).join(', '),
    },
    {
      key: 'from',
      label: 'From',
      render: from,
    },
    { key: 'used', label: 'Last used', render: (key: ApiKey) => day(key.lastUsedAt) ?? 'Never' },
    { key: 'state', label: 'Works', render: (key: ApiKey) => works(key) },
  ]
  const revoke = (key: ApiKey) => (
    <FormButton
      key="revoke"
      variant="delete"
      action={kernel.actionUrl('core', 'api-key-revoke')}
      fields={{ key: key.id, owner: key.userId }}
      aria-label={`Revoke ${key.name}`}
    >
      Revoke
    </FormButton>
  )

  return (
    <AdminScreen title="API Keys" flash={kernel.readFlash(searchParams.flash)}>
      <p>
        A key lets a script or another server act as you, within what you allow it and never beyond
        what you may do yourself. Send it in a header, never in an address:{' '}
        <code>Authorization: Bearer otw_…</code>
      </p>
      <ListTable
        caption="Your API keys"
        rows={mine}
        rowKey={(key) => key.id}
        empty="You have no keys."
        columns={columns}
        rowActions={(key) => [revoke(key)]}
      />

      <h2>Add a key</h2>
      {scopes.length === 0 ? (
        <p>No active plugin has anything a key of yours could do.</p>
      ) : (
        <form method="post" action={kernel.actionUrl('core', 'api-key-create')} data-download>
          <FormTable>
            <FormField label="Name" htmlFor="key-name" description="What it’s for, to know it by.">
              <input
                id="key-name"
                name="name"
                className="regular-text"
                maxLength={100}
                autoComplete="off"
                required
              />
            </FormField>
            <FormField label="May">
              <fieldset>
                <legend className="screen-reader-text">What the key may do</legend>
                {scopes.map((scope) => (
                  <p key={scope.name}>
                    <label>
                      <input type="checkbox" name="scopes" value={scope.name} /> {scope.label}{' '}
                      <code>{scope.name}</code>
                    </label>
                  </p>
                ))}
              </fieldset>
            </FormField>
            <FormField
              label="Works until"
              htmlFor="key-expires"
              description="Through that day. Empty: until you revoke it."
            >
              <input id="key-expires" type="date" name="expires" />
            </FormField>
            <FormField
              label="Only from"
              htmlFor="key-addresses"
              description="Addresses or ranges of the internet it may be used from, one to a line, a range written as an address and its prefix (/24). Empty: from anywhere. Behind a reverse proxy this is the caller’s address as your proxy reports it (CMS_TRUST_PROXY with CMS_ADDRESS_HEADER), and is only as good as that proxy setting the header on every request. This server’s own address, private networks and the ranges kept for documentation can’t be listed, by any setting. A caller on the server itself uses a key without a list."
            >
              <textarea id="key-addresses" name="addresses" rows={3} className="regular-text" />
            </FormField>
          </FormTable>
          <p className="description">
            The key is downloaded as a file, and that file is its only copy: the site keeps a hash
            of it. Reload this page to see the new key in the list.
          </p>
          <SubmitButton>Create Key</SubmitButton>
        </form>
      )}

      {others.length > 0 && (
        <>
          <h2>Other users’ keys</h2>
          <ListTable
            caption="Other users’ API keys"
            rows={others}
            rowKey={(key) => key.id}
            empty="Nobody else has a key."
            columns={[
              {
                key: 'owner',
                label: 'Whose',
                render: (key: ApiKey) => owners.get(key.userId)?.email ?? '—',
              },
              ...columns,
            ]}
            rowActions={(key) => {
              const owner = owners.get(key.userId)
              return owner && kernel.can(me, 'core.edit_user', owner) ? [revoke(key)] : []
            }}
          />
        </>
      )}
    </AdminScreen>
  )
}
