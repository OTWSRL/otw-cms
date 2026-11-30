import { describe, expect, it } from 'vitest'
import { parsePattern, Router } from '../src/router'

describe('Router', () => {
  it('matches static paths and extracts parameters', () => {
    const router = new Router<string>()
    router.add('shop', '/shop', 'shop')
    router.add('product', '/product/:slug', 'product')
    expect(router.match('/shop')?.route.value).toBe('shop')
    expect(router.match('/product/blue-mug')).toMatchObject({
      route: { value: 'product' },
      params: { slug: 'blue-mug' },
    })
    expect(router.match('/product')).toBeNull()
    expect(router.match('/product/a/b')).toBeNull()
  })

  it('matches the root path', () => {
    const router = new Router<string>()
    router.add('home', '/', 'home')
    expect(router.match('/')?.route.value).toBe('home')
  })

  it('prefers static segments over parameters regardless of registration order', () => {
    const router = new Router<string>()
    router.add('member', '/members/:user', 'member')
    router.add('me', '/members/me', 'me')
    expect(router.match('/members/me')?.route.value).toBe('me')
    expect(router.match('/members/ana')?.route.value).toBe('member')
  })

  it('orders matches by specificity, then by when each was added, whenever routes are added', () => {
    const router = new Router<string>()
    const paths = ['/:a/:b', '/shop/:b', '/:a/new', '/shop/new', '/:x/:y/:z', '/shop']
    router.add('first', paths[0]!, 'first')
    // A match between adds must not change where later routes land.
    expect(router.matchAll('/shop/new').map((match) => match.route.key)).toEqual(['first'])
    paths.slice(1).forEach((path, index) => router.add(`r${index}`, path, path, String(index)))
    expect(router.matchAll('/shop/new').map((match) => match.route.pattern)).toEqual([
      '/shop/new',
      '/shop/:b',
      '/:a/new',
      '/:a/:b',
    ])
    // Two of the same shape, in scopes of their own: the one added first comes first.
    router.add('get', '/items/:id', 'get', 'GET')
    router.add('post', '/items/:id', 'post', 'POST')
    expect(router.matchAll('/items/7').map((match) => match.route.key)).toEqual([
      'get',
      'post',
      'first',
    ])
  })

  it('ignores trailing slashes', () => {
    const router = new Router<string>()
    router.add('shop', '/shop/', 'shop')
    expect(router.match('/shop/')?.route.value).toBe('shop')
    expect(router.match('/shop')?.route.value).toBe('shop')
  })

  it('decodes parameters and rejects malformed encoding', () => {
    const router = new Router<string>()
    router.add('tag', '/tag/:name', 'tag')
    expect(router.match('/tag/caf%C3%A9')?.params).toEqual({ name: 'café' })
    expect(router.match('/tag/%E0%A4%A')).toBeNull()
  })

  it('rejects routes that would match the same URLs', () => {
    const router = new Router<string>()
    router.add('commerce.product', '/product/:slug', 'a')
    expect(() => router.add('shop.item', '/product/:id', 'b')).toThrow(
      'Route "shop.item" (/product/:id) conflicts with "commerce.product"',
    )
    expect(() => router.add('commerce.product', '/elsewhere', 'c')).toThrow('already registered')
  })

  it('allows the same shape in different scopes', () => {
    const router = new Router<string>()
    router.add('get', '/orders/:id', 'get', 'GET')
    router.add('delete', '/orders/:id', 'delete', 'DELETE')
    expect(
      router
        .matchAll('/orders/1')
        .map((m) => m.route.value)
        .sort(),
    ).toEqual(['delete', 'get'])
  })

  it('builds URLs with encoded parameters', () => {
    const router = new Router<string>()
    router.add('product', '/product/:slug', 'p')
    expect(router.url('product', { slug: 'a b/c' })).toBe('/product/a%20b%2Fc')
    expect(() => router.url('product')).toThrow('needs parameter "slug"')
    expect(() => router.url('missing')).toThrow('Unknown route')
  })
})

describe('Router with many routes', () => {
  it('matches as trying every route would: the same routes, in the same order', () => {
    const patterns: string[] = []
    const words = ['shop', 'cart', 'p', 'orders', 'items', 'a', 'b']
    // Every mix of fixed words and parameters, one to four segments long.
    const build = (prefix: string[], depth: number) => {
      if (prefix.length > 0) patterns.push('/' + prefix.join('/'))
      if (depth === 0) return
      for (const word of words.slice(0, 3)) build([...prefix, word], depth - 1)
      build([...prefix, `:p${prefix.length}`], depth - 1)
    }
    build([], 4)
    const router = new Router<number>()
    patterns.forEach((pattern, i) => router.add(`r${i}`, pattern, i))
    router.add('root', '/', -1)
    // The scan: every route, most specific first, then as added.
    const rank = (pattern: string) =>
      pattern
        .split('/')
        .slice(1)
        .map((part) => (part.startsWith(':') ? 1 : 0))
    const scan = (path: string) => {
      const parts = path === '/' ? [] : path.slice(1).split('/')
      return patterns
        .map((pattern, i) => ({ pattern, i, segments: pattern.slice(1).split('/') }))
        .filter(
          ({ segments }) =>
            segments.length === parts.length &&
            segments.every((segment, n) => segment.startsWith(':') || segment === parts[n]),
        )
        .sort((a, b) => {
          const [x, y] = [rank(a.pattern), rank(b.pattern)]
          for (let n = 0; n < x.length; n++) if (x[n] !== y[n]) return x[n]! - y[n]!
          return a.i - b.i
        })
        .map(({ i }) => `r${i}`)
    }
    for (const path of [
      '/shop',
      '/shop/cart',
      '/shop/7',
      '/x/y',
      '/shop/cart/p/9',
      '/p/p/p/p',
      '/9/8/7/6',
      '/shop/cart/p/orders/more',
      '/nothing/here/at/all/ever',
    ]) {
      expect(
        router.matchAll(path).map((match) => match.route.key),
        path,
      ).toEqual(scan(path))
    }
    expect(router.match('/')?.route.key).toBe('root')
    expect(patterns.length).toBeGreaterThan(300)
  })
})

describe('parsePattern', () => {
  it.each([
    ['product/:slug', 'must start with "/"'],
    ['/a//b', 'empty segment'],
    ['/a/:1bad', 'Invalid parameter'],
    ['/a/:id/:id', 'Duplicate parameter'],
  ])('rejects %s', (pattern, message) => {
    expect(() => parsePattern(pattern)).toThrow(message)
  })
})
