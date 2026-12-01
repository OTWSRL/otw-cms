import type { ConnectScreen as ConnectScreenProps } from '@otwdesign/core'

/**
 * Asks a signed-in customer whether another site may see their account. The same words on
 * every site, whatever its templates: what someone agrees to isn't a theme's to rephrase.
 * A plain form, so it works before any script does, and the site that asks never runs here.
 */
export function ConnectScreen({ client, problem, user, action, fields }: ConnectScreenProps) {
  if (problem !== null || client === null) {
    return (
      <section className="account account-connect">
        <h1>This link can’t be used</h1>
        <p role="alert">{problem}</p>
        <p>Nothing was shared. Go back to the site you came from and try again.</p>
      </section>
    )
  }
  // The address as a browser's bar shows it: the name, and the port when it isn't the usual.
  const host = new URL(client).host
  return (
    <section className="account account-connect">
      <h1>Let {host} into your account?</h1>
      <p>
        You are signed in as <strong>{user?.name || user?.email}</strong>.
      </p>
      <p>
        <strong>{host}</strong> is asking to use your account on this site: to see your name and
        email address and what your account holds here, such as orders and saved addresses, and to
        act as you here, such as changing those addresses or placing an order. It never sees your
        password.
      </p>
      <p>
        You can end this at any time from your account here, and it ends when you change your
        password or sign out everywhere.
      </p>
      <form method="post" action={action} className="account-form" aria-label="Connect a site">
        {Object.entries(fields).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <p>
          <button type="submit" name="decision" value="allow">
            Allow
          </button>{' '}
          <button type="submit" name="decision" value="deny">
            Cancel
          </button>
        </p>
      </form>
    </section>
  )
}
