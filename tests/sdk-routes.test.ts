/**
 * The SDK route names this channel depends on, pinned.
 *
 * `app.on('file.consent.accept', ...)` is an alias the SDK derives from an
 * invoke's `name` and `value.action`; nothing checks that the alias exists.
 * If a release renamed it, registration would still succeed, the route would
 * never match, and every file offered in a DM would sit there doing nothing
 * when the recipient clicks Accept — with no error anywhere. Same reasoning as
 * `auth-coverage.test.ts`: fail here, loudly, at the next SDK bump.
 *
 * Offline: constructing an App does no network, and nothing is started.
 */

import { test, expect, describe } from 'bun:test'
import { App } from '@microsoft/teams.apps'
import { sdkLogger } from '../src/sdk-logger.js'
import { postTo } from '../src/outbound.js'
import { graphTokenGetter } from '../src/sharepoint.js'

function router(): { select: (activity: Record<string, unknown>) => unknown[] } {
  const app = new App({
    clientId: '00000000-0000-0000-0000-000000000000',
    clientSecret: 'not-a-real-secret',
    tenantId: '00000000-0000-0000-0000-000000000000',
    logger: sdkLogger,
  })
  app.on('file.consent.accept' as never, (() => {}) as never)
  app.on('file.consent.decline' as never, (() => {}) as never)
  return (app as unknown as { router: { select: (a: Record<string, unknown>) => unknown[] } }).router
}

function consentInvoke(action: 'accept' | 'decline'): Record<string, unknown> {
  return {
    type: 'invoke',
    name: 'fileConsent/invoke',
    value: { type: 'fileUpload', action, context: { uploadId: 'x' } },
  }
}

describe('fileConsent invoke routing', () => {
  test.each([['accept'], ['decline']] as const)('an %s invoke reaches a handler', action => {
    expect(router().select(consentInvoke(action))).toHaveLength(1)
  })

  test('accept and decline do not both fire for one invoke', () => {
    // They share a handler here, but a single invoke matching both routes would
    // mean the upload runs twice.
    expect(router().select(consentInvoke('accept'))).toHaveLength(1)
  })

  test('an ordinary message does not reach the consent handler', () => {
    expect(router().select({ type: 'message', text: 'hello' })).toHaveLength(0)
  })
})

/** An unsigned token that names the scope it was requested for. */
function fakeToken(scope: unknown): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'none' })}.${part({ scope })}.x`
}

function appWith(serviceUrl?: string): App {
  const token = async (scope: unknown) => fakeToken(scope)
  return new App({ clientId: 'x', token, serviceUrl, logger: sdkLogger } as never)
}

describe('outbound routes', () => {
  const CHANNEL = '19:abc@thread.tacv2'

  async function capture(run: (app: App) => Promise<unknown>): Promise<string[]> {
    const calls: string[] = []
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: req => {
        calls.push(`${req.method} ${decodeURIComponent(new URL(req.url).pathname)}`)
        return Response.json({ id: 'sent-1' })
      },
    })
    try {
      await run(appWith(`http://127.0.0.1:${server.port}`))
    } finally {
      await server.stop(true)
    }
    return calls
  }

  test('a thread reply is addressed by the ;messageid= conversation id', async () => {
    // The request verified against a live tenant. app.reply() no longer makes it.
    const message = { type: 'message', text: 'hi' }
    expect(await capture(app => postTo(app, CHANNEL, '1700000000000')(message))).toEqual([
      `POST /v3/conversations/${CHANNEL};messageid=1700000000000/activities`,
    ])
  })

  test('a reaction goes to the bot API, which accepts an application', async () => {
    expect(await capture(app => app.api.reactions.add(CHANNEL, '1700000000001', 'like'))).toEqual([
      `PUT /v3/conversations/${CHANNEL}/activities/1700000000001/reactions/like`,
    ])
  })
})

describe('tokens read off the SDK clients', () => {
  // Pasted images and SharePoint uploads make their own requests with the token
  // on these clients' `http`. If a release moved it, both would fail live only.
  test('the API client yields a Bot Framework token, the Graph client a Graph one', async () => {
    const app = appWith()
    expect(await graphTokenGetter(app.api, 'Bot Framework')()).toBe(
      fakeToken('https://api.botframework.com/.default'),
    )
    expect(await graphTokenGetter(app.graph)()).toBe(fakeToken('https://graph.microsoft.com/.default'))
  })
})
