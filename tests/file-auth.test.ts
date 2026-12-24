import { test, expect, describe, beforeAll, afterAll } from 'bun:test'
import { createPublicKey, generateKeyPairSync, verify, X509Certificate } from 'crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import type { RequestListener } from 'http'
import { createServer, type Server } from 'https'
import { tmpdir } from 'os'
import { join } from 'path'
import { certificateTokenGetter, fetchExact, fileAuthHeaders } from '../src/file-auth.js'

const CLIENT = '00000000-0000-4000-8000-000000000001'
const TENANT = '11111111-1111-1111-1111-111111111111'
const FILE_URL = 'https://contoso-my.sharepoint.com/personal/x/download.aspx?id=1'

const dir = mkdtempSync(join(tmpdir(), 'msteams-cert-'))
const pemPath = join(dir, 'bot.pem')

beforeAll(() => {
  // The commands SETUP.md gives, so the file they produce is the one tested.
  const made = Bun.spawnSync([
    'openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-days', '2', '-nodes',
    '-subj', '/CN=localhost', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'),
  ])
  if (!made.success) throw new Error(made.stderr.toString())
  const read = (name: string) => readFileSync(join(dir, name), 'utf8')
  writeFileSync(pemPath, read('key.pem') + read('cert.pem'))
})

describe('fileAuthHeaders', () => {
  test('the token is requested for the host of the URL', async () => {
    const scopes: string[] = []
    const headers = await fileAuthHeaders({
      url: FILE_URL,
      getToken: async scope => (scopes.push(scope), 'TOKEN'),
    })
    expect(headers).toEqual({ Authorization: 'Bearer TOKEN' })
    expect(scopes).toEqual(['https://contoso-my.sharepoint.com/.default'])
  })

  test('no token is requested for a host that is not SharePoint', async () => {
    // The URL comes from a message. A Graph URL fetched with a Graph token would
    // hand the sender whatever the bot can read.
    for (const url of [
      'https://graph.microsoft.com/v1.0/users',
      'https://sharepoint.com.evil.example/x',
      'https://evilsharepoint.com/x',
      'http://contoso.sharepoint.com/x',
      'https://contoso.sharepoint.com:8443/x',
      'https://contoso.sharepoint.com@evil.example/x',
      'not a url',
    ]) {
      const headers = await fileAuthHeaders({
        url,
        getToken: async () => {
          throw new Error('must not be called')
        },
        log: line => {
          throw new Error(line)
        },
      })
      expect(headers).toEqual({})
    }
  })

  test('without a certificate a pre-authorized URL still works', async () => {
    expect(await fileAuthHeaders({ url: `${FILE_URL}&TempAuth=x` })).toEqual({})
  })

  test('without a certificate or tempauth the error says what to set up', async () => {
    await expect(fileAuthHeaders({ url: FILE_URL })).rejects.toThrow(/need a certificate/)
  })

  test('a failed token request logs its code and never the scope', async () => {
    const lines: string[] = []
    const getToken = async (scope: string) => {
      throw new Error(`AADSTS700027: no key for ${scope}`)
    }
    const log = (line: string) => void lines.push(line)

    expect(await fileAuthHeaders({ url: `${FILE_URL}&tempauth=x`, getToken, log })).toEqual({})
    const err = await fileAuthHeaders({ url: FILE_URL, getToken, log }).catch((e: Error) => e)

    expect(lines).toEqual(Array(2).fill('file token request failed (AADSTS700027)'))
    expect((err as Error).message).toMatch(/could not get a token/)
    expect((err as Error).message).not.toContain('contoso')
  })
})

describe('certificateTokenGetter', () => {
  test('it signs in with the certificate, not a secret', async () => {
    let url = ''
    let form = new URLSearchParams()
    const real = globalThis.fetch
    globalThis.fetch = (async (input: string, init: RequestInit) => {
      url = String(input)
      form = new URLSearchParams(String(init.body))
      return Response.json({ token_type: 'Bearer', expires_in: 3600, access_token: 'FILE_TOKEN' })
    }) as unknown as typeof fetch
    let token: string
    try {
      token = await certificateTokenGetter({ clientId: CLIENT, tenantId: TENANT, path: pemPath })(
        'https://contoso.sharepoint.com/.default',
      )
    } finally {
      globalThis.fetch = real
    }

    expect(token).toBe('FILE_TOKEN')
    expect(url).toStartWith(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`)
    expect(form.get('scope')).toContain('https://contoso.sharepoint.com/.default')
    expect(form.has('client_secret')).toBe(false)

    const [head, claims, signature] = form.get('client_assertion')!.split('.')
    const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString())
    const cert = new X509Certificate(readFileSync(pemPath))
    expect(decode(head)['x5t#S256']).toBe(
      Buffer.from(cert.fingerprint256.replaceAll(':', ''), 'hex').toString('base64url'),
    )
    expect(decode(claims).iss).toBe(CLIENT)
    const key = { key: createPublicKey(cert.publicKey.export({ type: 'spki', format: 'pem' })), padding: 6, saltLength: 32 }
    expect(verify('sha256', Buffer.from(`${head}.${claims}`), key, Buffer.from(signature, 'base64url'))).toBe(true)
  })

  test('a file without a key fails when it is loaded, not on first use', () => {
    expect(() =>
      certificateTokenGetter({ clientId: CLIENT, tenantId: TENANT, path: join(dir, 'cert.pem') }),
    ).toThrow(/no unencrypted private key/)
  })

  test('so does a key that belongs to another certificate', () => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    })
    const path = join(dir, 'mismatch.pem')
    writeFileSync(path, privateKey + readFileSync(join(dir, 'cert.pem'), 'utf8'))
    expect(() => certificateTokenGetter({ clientId: CLIENT, tenantId: TENANT, path })).toThrow(
      /does not belong/,
    )
  })
})

describe('fetchExact', () => {
  type Seen = { method?: string; url?: string; host?: string; auth?: string; body: string }
  let server: Server
  let otherHost: Server
  let base = ''
  let seen: Seen[] = []
  const tls = process.env.NODE_TLS_REJECT_UNAUTHORIZED
  // Not `localhost`: it is ::1 on some machines and 127.0.0.1 on others.
  const urlOf = (s: Server) => `https://127.0.0.1:${(s.address() as { port: number }).port}`

  beforeAll(async () => {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
    const pem = readFileSync(pemPath)
    const answer: RequestListener = async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      seen.push({ method: req.method, url: req.url, host: req.headers.host, auth: req.headers.authorization, body })
      if (req.url === '/away') return void res.writeHead(302, { location: `${urlOf(otherHost)}/there?a='b'` }).end()
      if (req.url === '/same') return void res.writeHead(302, { location: "/there?a='b'" }).end()
      const relative = /^\/dir\/from\?to=(.+)$/.exec(req.url!)?.[1]
      if (relative) return void res.writeHead(302, { location: decodeURIComponent(relative) }).end()
      if (req.url === '/loop') return void res.writeHead(302, { location: '/loop' }).end()
      if (req.url === '/plain') return void res.writeHead(302, { location: 'http://127.0.0.1/x' }).end()
      if (req.url === '/empty') return void res.writeHead(204).end()
      res.writeHead(201, { 'x-test': 'yes' }).end('hello')
    }
    server = createServer({ key: pem, cert: pem }, answer)
    otherHost = createServer({ key: pem, cert: pem }, answer)
    for (const s of [server, otherHost]) await new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve))
    base = urlOf(server)
  })
  afterAll(() => {
    server.close()
    otherHost.close()
    if (tls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = tls
  })

  const get = async (path: string, init: RequestInit = {}) => {
    seen = []
    return await fetchExact(base + path, init)
  }

  test('the path and query arrive byte for byte', async () => {
    // fetch turns the quotes in the query into %27, and SharePoint refuses that.
    const path = "/personal/O'Brien/a%20(1)%2f.pdf?u='x'&t=a%2Bb~"
    const res = await get(path)
    expect(seen[0].url).toBe(path)
    expect(res.status).toBe(201)
    expect(res.headers.get('x-test')).toBe('yes')
    expect(await res.text()).toBe('hello')
  })

  test('a PUT carries its body and headers', async () => {
    await get('/up', { method: 'PUT', body: new Uint8Array(Buffer.from('bytes')), headers: { Authorization: 'Bearer T' } })
    expect(seen[0]).toMatchObject({ method: 'PUT', body: 'bytes', auth: 'Bearer T' })
  })

  test('the token does not follow a redirect to another host', async () => {
    await get('/away', { headers: { Authorization: 'Bearer T' } })
    expect(seen.map(s => s.auth)).toEqual(['Bearer T', undefined])
    expect(seen[1].url).toBe("/there?a='b'")
  })

  test('the token does follow a redirect on the same host', async () => {
    await get('/same', { headers: { Authorization: 'Bearer T' } })
    expect(seen.map(s => s.auth)).toEqual(['Bearer T', 'Bearer T'])
    expect(seen[1].url).toBe("/there?a='b'")
  })

  test('a redirect keeps its query byte for byte, whatever form it takes', async () => {
    const host = new URL(base).host
    for (const [location, expected] of [
      [`${base}/there?a='b'`, "/there?a='b'"],
      [`//${host}/there?a='b'`, "/there?a='b'"],
      ["/there?a='b'&c=%27", "/there?a='b'&c=%27"],
      ["next?a='b'", "/dir/next?a='b'"],
      ["../up?a='b'", "/up?a='b'"],
      ["?a='b'", "/dir/from?a='b'"],
    ] as const) {
      await get(`/dir/from?to=${encodeURIComponent(location)}`)
      expect(seen[1]?.url).toBe(expected)
    }
  })

  test('redirects are bounded, never leave https, and can be refused', async () => {
    await expect(get('/loop')).rejects.toThrow()
    expect(seen).toHaveLength(6)
    await expect(get('/plain')).rejects.toThrow(/https/)
    await expect(get('/same', { redirect: 'error' })).rejects.toThrow()
    expect(seen).toHaveLength(1)
  })

  test('an empty response and an abort both settle', async () => {
    expect((await get('/empty')).status).toBe(204)
    await expect(get('/there', { signal: AbortSignal.abort() })).rejects.toThrow()
  })
})
