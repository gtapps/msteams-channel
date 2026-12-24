/**
 * SDK logging, to stderr only.
 *
 * The SDK's default logger prints info lines on stdout, which in this process is
 * the MCP transport. Its TokenManager also warns at every start that its own
 * file downloader has no credential. This plugin does not use that downloader
 * (see `file-auth.ts`), and the warning names settings that would do nothing.
 */

import type { AppOptions, IPlugin } from '@microsoft/teams.apps'

type Logger = NonNullable<AppOptions<IPlugin>['logger']>

function logger(name: string): Logger {
  const write = (...msg: unknown[]) =>
    void process.stderr.write(`${name}: ${msg.map(m => (m instanceof Error ? m.message : String(m))).join(' ')}\n`)
  const ignore = () => {}
  return {
    error: write,
    warn: name.endsWith('/TokenManager') ? ignore : write,
    info: ignore,
    debug: ignore,
    trace: ignore,
    log: (level: string, ...msg: unknown[]) => {
      if (level === 'error' || level === 'warn') write(...msg)
    },
    child: (child: string) => logger(`${name}/${child}`),
  } as Logger
}

export const sdkLogger = logger('teams sdk')
