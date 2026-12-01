import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ConnectScreen } from '../src/site/connect'

const asked = {
  client: 'https://front.example:8443',
  problem: null,
  user: { email: 'ann@example.com', name: 'Ann Rossi' },
  action: '/api/p/core/actions/account-connect',
  fields: { client: 'https://front.example:8443', state: 'a"b<c' },
}

describe('the screen that asks whether a site may see an account', () => {
  it('names the site as a browser shows it, says whose account, and posts the answer back', () => {
    const html = renderToStaticMarkup(<ConnectScreen {...asked} />)
    expect(html).toContain('Let front.example:8443 into your account?')
    expect(html).toContain('<strong>Ann Rossi</strong>')
    // It says the site acts as them, not only that it looks.
    expect(html).toContain(
      'to act as you here, such as changing those addresses or placing an order.',
    )
    expect(html).toContain('It never sees your password.')
    expect(html).toMatch(
      /<form [^>]*action="\/api\/p\/core\/actions\/account-connect" method="post">/,
    )
    expect(html).toContain('<button type="submit" value="allow" name="decision">Allow</button>')
    expect(html).toContain('<button type="submit" value="deny" name="decision">Cancel</button>')
    // What came with the request goes back as it was, and as text: it is markup nowhere.
    expect(html).toContain('<input type="hidden" name="state" value="a&quot;b&lt;c"/>')
    expect(html).not.toContain('<script')
  })

  it('offers nothing to press when the request can’t be answered', () => {
    const html = renderToStaticMarkup(
      <ConnectScreen
        {...asked}
        client={null}
        problem="This site doesn’t know the site that sent you."
        fields={{}}
      />,
    )
    expect(html).toContain('This link can’t be used')
    expect(html).toContain('doesn’t know the site that sent you')
    expect(html).not.toContain('<form')
    expect(html).not.toContain('<button')
  })
})
