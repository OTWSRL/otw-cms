import type { ApiRoute } from '@otwdesign/sdk'
import { boundedJson } from './body'
import { ConnectError, bearerToken, type ConnectionService } from './connections'

/*
 * What a connected site's own pages call, from their own address: trading the code for a
 * token, asking who the customer is, and ending the connection. Each is for the sites listed
 * in Settings alone, and never cached.
 */

const MAX_BODY = 4 * 1024
const answer = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

export function connectRoutes(connections: ConnectionService): ApiRoute[] {
  return [
    {
      // OAuth's token endpoint, for the one grant there is: a code, with its PKCE secret.
      method: 'POST',
      path: '/connect/token',
      cors: { origins: 'listed' },
      // A page trades one code per sign-in: more than a few a minute is someone guessing.
      rateLimit: { limit: 20, windowSeconds: 60 },
      handler: async (request) => {
        const body = await boundedJson(request, MAX_BODY)
        if (!body) return answer({ error: 'invalid_request' }, 400)
        try {
          const { token, expiresAt } = await connections.exchange({
            code: body.code,
            verifier: body.code_verifier,
            redirectUri: body.redirect_uri,
            // Where the page that asks is: the browser says, and no page can say otherwise.
            origin: request.headers.get('origin'),
          })
          return answer({
            access_token: token,
            token_type: 'Bearer',
            expires_in: Math.floor((expiresAt.getTime() - Date.now()) / 1000),
          })
        } catch (error) {
          if (error instanceof ConnectError) return answer({ error: error.code }, 400)
          throw error
        }
      },
    },
    {
      // Who the customer is, for the site to greet them by.
      method: 'GET',
      path: '/connect/me',
      cors: { origins: 'listed' },
      customer: true,
      handler: async (_request, context) => {
        const user = await context.user()
        if (!user || !context.connection) return answer({ error: 'Not connected' }, 401)
        return answer({ id: user.id, email: user.email, name: user.name })
      },
    },
    {
      // The site's own "sign out": its token ends here and now.
      method: 'POST',
      path: '/connect/revoke',
      cors: { origins: 'listed' },
      customer: true,
      handler: async (request, context) => {
        const token = bearerToken(request)
        if (!token || !context.connection) return answer({ error: 'Not connected' }, 401)
        await connections.end(token, request.headers.get('origin'))
        return answer({ revoked: true })
      },
    },
  ]
}
