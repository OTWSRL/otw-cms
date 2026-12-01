import { describe, expect, it } from 'vitest'
import { bootKernel, formPost, ORIGIN, plugin, redirectOf, signIn } from './helpers'

declare module '@otwdesign/sdk' {
  interface Capabilities {
    'ledger.export': true
  }
}

/** A plugin whose admin action hands back whatever file the test names. */
async function site(file: unknown) {
  const ledger = plugin('ledger', {
    setup(cms) {
      cms.auth.capability('ledger.export', { label: 'Export the ledger' })
    },
  })
  const kernel = await bootKernel({
    plugins: [ledger],
    admin: [
      {
        plugin: ledger,
        setup(cms) {
          cms.admin.action({
            name: 'export',
            capability: 'ledger.export',
            handler: () => ({ download: file as never, notice: 'Unused', redirect: '/admin' }),
          })
        },
      },
    ],
  })
  const admin = await signIn(kernel)
  const post = (headers: Record<string, string> = {}) =>
    kernel.handleApi(
      formPost(
        kernel.actionUrl('ledger', 'export'),
        {},
        { cookie: admin.cookie, referer: `${ORIGIN}/admin/ledger`, ...headers },
      ),
    )
  return { kernel, post }
}

describe('an admin action that answers with a file', () => {
  it('hands the browser the file to save, never to show, and nothing keeps a copy', async () => {
    const { post } = await site({
      filename: 'ledger-2026-12.csv',
      contentType: 'text/csv; charset=utf-8',
      body: 'date,amount\n2026-12-01,10.00\n',
    })
    const response = await post()
    expect(response.status).toBe(200)
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="ledger-2026-12.csv"',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    })
    expect(await response.text()).toBe('date,amount\n2026-12-01,10.00\n')
  })

  it('takes bytes as well as text', async () => {
    const { post } = await site({
      filename: 'ledger.bin',
      contentType: 'application/octet-stream',
      body: new Uint8Array([1, 2, 3]),
    })
    expect([...new Uint8Array(await (await post()).arrayBuffer())]).toEqual([1, 2, 3])
  })

  it('is still only for a form posted from this site', async () => {
    const { post } = await site({ filename: 'a.csv', contentType: 'text/csv', body: 'x' })
    expect((await post({ origin: 'https://evil.example' })).status).toBe(403)
  })

  it.each([
    ['a name with a path', { filename: '../ledger.csv', contentType: 'text/csv', body: 'x' }],
    ['a name with a quote', { filename: 'a".csv', contentType: 'text/csv', body: 'x' }],
    ['a name with a line break', { filename: 'a\r\nx: y.csv', contentType: 'text/csv', body: 'x' }],
    ['no name', { contentType: 'text/csv', body: 'x' }],
    ['a type with a line break', { filename: 'a.csv', contentType: 'text/csv\r\nx: y', body: 'x' }],
    ['a type that isn’t one', { filename: 'a.csv', contentType: 'csv', body: 'x' }],
    ['a body that isn’t text or bytes', { filename: 'a.csv', contentType: 'text/csv', body: 7 }],
  ])('refuses %s, as any failed action', async (_what, file) => {
    const { kernel, post } = await site(file)
    const refused = redirectOf(kernel, await post())
    expect(refused.status).toBe(303)
    expect(refused.flash).toEqual({
      kind: 'error',
      message: 'Something went wrong. Check the server log.',
    })
  })
})
