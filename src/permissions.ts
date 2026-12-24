/**
 * Permission-relay grammar and pending-request bookkeeping.
 *
 * Split out of server.ts so the two security-relevant properties — what counts
 * as a verdict, and that a verdict fires at most once — are unit-testable
 * without a live tenant.
 */

import { outboundAllowed, type Access, type ConversationType, type OutboundTarget } from './gate.js'

/**
 * From the same spec the official plugins inline (anthropics/claude-cli-internal
 * `src/services/mcp/channelPermissions.ts`): five lowercase letters with 'l'
 * excluded so it cannot be misread as '1'. Case-insensitive, because phone
 * keyboards capitalize the first word.
 *
 * Anchored at both ends deliberately. A bare "yes", or "yes do it abcde", is
 * conversation and must reach the session as chat — silently swallowing it as a
 * verdict would be both a lost message and an unintended approval.
 */
export const PERMISSION_REPLY_RE = /^\s*(y|yes|n|no)\s+([a-km-z]{5})\s*$/i

export type Verdict = { requestId: string; behavior: 'allow' | 'deny' }

/**
 * Parse a message as a permission verdict, or undefined if it is just chat.
 *
 * Only a DM can carry one: an opted-in group or channel may admit anyone in it,
 * and it is never sent the prompt.
 */
export function parseVerdict(text: string, conversationType: ConversationType): Verdict | undefined {
  if (conversationType !== 'personal') return undefined
  const m = PERMISSION_REPLY_RE.exec(text)
  if (!m) return undefined
  return {
    requestId: m[2]!.toLowerCase(),
    behavior: m[1]!.toLowerCase().startsWith('y') ? 'allow' : 'deny',
  }
}

/** The DMs a permission request goes to: those the bot may write to right now. */
export function permissionRecipients<T extends OutboundTarget>(refs: T[], access: Access): T[] {
  return refs.filter(ref => ref.conversationType === 'personal' && outboundAllowed(ref, access).allowed)
}

const DESCRIPTION_CHARS = 200
const PREVIEW_HEAD_CHARS = 500
const PREVIEW_TAIL_CHARS = 200

/**
 * One line, with nothing invisible in it. The fields are written by the model,
 * possibly while reading hostile content, so a line break or a direction
 * override must not be able to dress one up as part of our own prompt.
 */
function oneLine(value: string): string[] {
  return [...value.replace(/[\s\p{C}]+/gu, ' ').trim()]
}

/**
 * The message an approver sees. A long input keeps its end as well as its start
 * and says how much is missing: the dangerous half of a command is often last.
 */
export function permissionPrompt(p: {
  requestId: string
  toolName: string
  description: string
  inputPreview: string
}): string {
  const description = oneLine(p.description)
  const input = oneLine(p.inputPreview)
  const hidden = input.length - PREVIEW_HEAD_CHARS - PREVIEW_TAIL_CHARS
  const preview =
    hidden > 0
      ? `${input.slice(0, PREVIEW_HEAD_CHARS).join('')} [… ${hidden} characters not shown …] ${input.slice(-PREVIEW_TAIL_CHARS).join('')}`
      : input.join('')
  return [
    `🔐 Permission requested: ${oneLine(p.toolName).slice(0, 120).join('')}`,
    description.length > DESCRIPTION_CHARS
      ? `Claude says: ${description.slice(0, DESCRIPTION_CHARS).join('')}…`
      : description.length > 0 && `Claude says: ${description.join('')}`,
    preview && `Input: ${preview}`,
    `Reply "y ${p.requestId}" to allow, or "n ${p.requestId}" to deny.`,
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * Live permission requests awaiting a verdict.
 *
 * `take` is the one-shot gate: it returns true at most once per request id, so
 * a duplicate Bot Framework redelivery, or the sender simply typing the same
 * answer twice, cannot emit a second verdict for the same request.
 */
export class PendingPermissions {
  private readonly live = new Map<string, { toolName: string }>()

  add(requestId: string, toolName: string): void {
    this.live.set(requestId, { toolName })
  }

  /** Claim a request. True only for the first caller. */
  take(requestId: string): boolean {
    return this.live.delete(requestId)
  }

  get size(): number {
    return this.live.size
  }
}
