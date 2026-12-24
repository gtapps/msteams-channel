/**
 * Authenticating the file URLs Teams hands a bot in a personal chat.
 *
 * From 2027-03-01 an attachment's `downloadUrl` and a consent invoke's
 * `uploadUrl` stop carrying `tempauth` and answer 401 without an app-only bearer
 * token for the URL's own host. SharePoint rejects a token acquired with a
 * client secret, so this needs a certificate on the app registration. The client
 * secret keeps serving everything else.
 * https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/bots-filesv4
 *
 * The SDK does this only for downloads made through `ctx.files`. We download
 * from a queued activity, after `ctx` is gone, and uploads are always the bot's
 * own request, so the token is acquired here with the library the SDK uses.
 */

import { ConfidentialClientApplication } from '@azure/msal-node'
import { createPrivateKey, X509Certificate } from 'crypto'
import { readFileSync } from 'fs'
import { request } from 'https'
import { Readable } from 'stream'

/** App-only token for a scope such as `https://contoso-my.sharepoint.com/.default`. */
export type FileTokenGetter = (scope: string) => Promise<string>

const MAX_REDIRECTS = 5

/**
 * `path` is one PEM file holding the certificate and its unencrypted private
 * key. Throws when it cannot be used, so a bad file shows up at boot rather than
 * on somebody's first upload.
 */
export function certificateTokenGetter(p: {
  clientId: string
  tenantId: string
  path: string
}): FileTokenGetter {
  const pem = readFileSync(p.path, 'utf8')
  const certificate = new X509Certificate(pem)
  const privateKey = privateKeyOf(pem)
  if (!certificate.checkPrivateKey(createPrivateKey(privateKey))) {
    throw new Error('the private key does not belong to the first certificate in the file')
  }
  const client = new ConfidentialClientApplication({
    auth: {
      clientId: p.clientId,
      authority: `https://login.microsoftonline.com/${p.tenantId}`,
      clientCertificate: {
        thumbprintSha256: certificate.fingerprint256.replaceAll(':', ''),
        privateKey,
      },
    },
  })
  // MSAL caches by scope and renews before expiry.
  return async scope => {
    const result = await client.acquireTokenByClientCredential({ scopes: [scope] })
    if (!result?.accessToken) throw new Error('no token was returned')
    return result.accessToken
  }
}

function privateKeyOf(pem: string): string {
  const key = /-----BEGIN (?:RSA )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA )?PRIVATE KEY-----/.exec(pem)?.[0]
  if (!key) throw new Error('no unencrypted private key in the file')
  return key
}

/**
 * The Authorization header for a file URL, or none when it needs none.
 *
 * The token only ever goes to SharePoint. The URL arrives in a message, and its
 * host decides the token's audience: without this check a URL on
 * graph.microsoft.com would be fetched with the bot's Graph authority.
 *
 * Errors and log lines carry an error code only. MSAL's messages can name the
 * scope, which identifies the tenant's SharePoint.
 */
export async function fileAuthHeaders(p: {
  url: string
  getToken?: FileTokenGetter
  log?: (line: string) => void
}): Promise<Record<string, string>> {
  let url: URL
  try {
    url = new URL(p.url)
  } catch {
    return {}
  }
  if (url.protocol !== 'https:' || url.port || !url.hostname.endsWith('.sharepoint.com')) return {}

  if (p.getToken) {
    try {
      return { Authorization: `Bearer ${await p.getToken(`https://${url.hostname}/.default`)}` }
    } catch (err) {
      p.log?.(`file token request failed (${errorCode(err)})`)
    }
  }
  // Pre-authorized, so it works without a token until 2027-03-01. After that
  // date no URL carries it and this fallback can go.
  if ([...url.searchParams.keys()].some(k => k.toLowerCase() === 'tempauth')) return {}
  throw new Error(
    p.getToken
      ? 'the bot could not get a token for this file: see SETUP.md, "Certificate for DM files"'
      : 'Teams files need a certificate on the bot: see SETUP.md, "Certificate for DM files"',
  )
}

function errorCode(err: unknown): string {
  const message = err instanceof Error ? err.message : ''
  return /AADSTS\d+/.exec(message)?.[0] ?? String((err as { errorCode?: string })?.errorCode ?? 'unknown error')
}

/**
 * `fetch` for file URLs, sending the path and query exactly as received.
 *
 * Fetch, in Bun as in Node, rewrites `'` in a query to `%27`, and SharePoint
 * then refuses the URL. Implements only what the two callers use. As with fetch,
 * an error may carry the URL, so callers must not let one escape.
 */
export const fetchExact = (async (input: string, init: RequestInit = {}) => {
  const headers = { ...(init.headers as Record<string, string> | undefined) }
  let url = input
  for (let hop = 0; ; hop++) {
    const res = await send(url, { ...init, headers })
    const location = res.headers.get('location')
    if (res.status < 300 || res.status > 399 || !location) return res

    await res.body?.cancel().catch(() => {})
    if (init.redirect === 'error' || hop === MAX_REDIRECTS) throw new Error('unexpected redirect')
    // new URL() rewrites `'` too, so only the forms that need resolving go through it.
    const next = /^https:\/\//i.test(location)
      ? location
      : /^\/(?!\/)/.test(location)
        ? new URL(url).origin + location
        : new URL(location, url).href
    // Storage answers with a redirect to the host holding the bytes, which is
    // not the audience of this token.
    if (new URL(next).host !== new URL(url).host) delete headers.Authorization
    url = next
  }
}) as unknown as typeof fetch

function send(url: string, init: RequestInit): Promise<Response> {
  const { protocol, hostname, port } = new URL(url)
  if (protocol !== 'https:') return Promise.reject(new Error('not an https URL'))
  const slash = url.indexOf('/', 'https://'.length)
  const path = slash === -1 ? '/' : url.slice(slash)
  const body = init.body as Uint8Array | undefined
  return new Promise((resolve, reject) => {
    const req = request(
      {
        method: init.method ?? 'GET',
        hostname,
        port,
        path,
        headers: {
          ...(init.headers as Record<string, string>),
          ...(body ? { 'Content-Length': String(body.byteLength) } : {}),
        },
        signal: init.signal ?? undefined,
      },
      msg => {
        const status = msg.statusCode ?? 0
        const empty = status === 204 || status === 205 || status === 304
        if (empty) msg.resume()
        const headers = new Headers()
        for (const [name, value] of Object.entries(msg.headers)) headers.set(name, String(value))
        const stream = empty ? null : (Readable.toWeb(msg) as unknown as ReadableStream)
        resolve(new Response(stream, { status, headers }))
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}
