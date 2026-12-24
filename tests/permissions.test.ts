import { describe, expect, test } from 'bun:test'
import { DEFAULT_ACCESS } from '../src/gate.js'
import {
  parseVerdict,
  PendingPermissions,
  permissionPrompt,
  permissionRecipients,
} from '../src/permissions.js'

describe('verdict grammar', () => {
  test('the four accepted forms parse', () => {
    expect(parseVerdict('y abcde', 'personal')).toEqual({ requestId: 'abcde', behavior: 'allow' })
    expect(parseVerdict('yes abcde', 'personal')).toEqual({ requestId: 'abcde', behavior: 'allow' })
    expect(parseVerdict('n abcde', 'personal')).toEqual({ requestId: 'abcde', behavior: 'deny' })
    expect(parseVerdict('no abcde', 'personal')).toEqual({ requestId: 'abcde', behavior: 'deny' })
  })

  test('phone keyboards capitalize, so case is ignored', () => {
    expect(parseVerdict('Y ABCDE', 'personal')).toEqual({ requestId: 'abcde', behavior: 'allow' })
  })

  test('surrounding whitespace is tolerated', () => {
    expect(parseVerdict('  y abcde  ', 'personal')).toEqual({ requestId: 'abcde', behavior: 'allow' })
  })

  test('a bare yes is conversation, not a verdict', () => {
    // This is the load-bearing case: swallowing it would both lose a message
    // and grant a permission the sender never named.
    expect(parseVerdict('yes', 'personal')).toBeUndefined()
    expect(parseVerdict('no', 'personal')).toBeUndefined()
    expect(parseVerdict('yes please', 'personal')).toBeUndefined()
  })

  test('chatter around a code does not count', () => {
    expect(parseVerdict('yes abcde do it', 'personal')).toBeUndefined()
    expect(parseVerdict('I think yes abcde', 'personal')).toBeUndefined()
  })

  test("'l' is excluded from the alphabet so it cannot be read as '1'", () => {
    expect(parseVerdict('y abcdl', 'personal')).toBeUndefined()
    expect(parseVerdict('y abcd1', 'personal')).toBeUndefined()
  })

  test('the id is exactly five letters', () => {
    expect(parseVerdict('y abcd', 'personal')).toBeUndefined()
    expect(parseVerdict('y abcdef', 'personal')).toBeUndefined()
  })

  test('a maybe is not a verdict', () => {
    expect(parseVerdict('maybe abcde', 'personal')).toBeUndefined()
    expect(parseVerdict('yep abcde', 'personal')).toBeUndefined()
  })
})

describe('who may be asked, and may answer', () => {
  test('a group chat or channel cannot vote, even when the bot listens there', () => {
    expect(parseVerdict('y abcde', 'groupChat')).toBeUndefined()
    expect(parseVerdict('y abcde', 'channel')).toBeUndefined()
  })

  const refs = [
    { conversationId: 'dm-ok', conversationType: 'personal', senderId: 'aaa' },
    { conversationId: 'dm-removed', conversationType: 'personal', senderId: 'bbb' },
    { conversationId: 'dm-old', conversationType: 'personal' },
    { conversationId: 'room', conversationType: 'groupChat' },
  ]
  const access = {
    ...DEFAULT_ACCESS,
    allowFrom: ['AAA'],
    groups: { room: { requireMention: false, allowFrom: [] } },
  }

  test('only DMs of people allowed right now are asked', () => {
    expect(permissionRecipients(refs, access).map(r => r.conversationId)).toEqual(['dm-ok'])
  })

  test("nobody is asked while access is 'disabled'", () => {
    expect(permissionRecipients(refs, { ...access, dmPolicy: 'disabled' })).toEqual([])
  })
})

describe('the prompt an approver sees', () => {
  const prompt = (over: Partial<Parameters<typeof permissionPrompt>[0]> = {}) =>
    permissionPrompt({
      requestId: 'abcde',
      toolName: 'Bash',
      description: 'Remove the build output',
      inputPreview: '{"command":"rm -rf dist"}',
      ...over,
    })

  test('it shows what is being approved, not only the tool', () => {
    expect(prompt()).toBe(
      '🔐 Permission requested: Bash\n\n' +
        'Claude says: Remove the build output\n\n' +
        'Input: {"command":"rm -rf dist"}\n\n' +
        'Reply "y abcde" to allow, or "n abcde" to deny.',
    )
  })

  test('a field cannot add lines or hide characters', () => {
    // The model writes these, so they must not be able to imitate our own text.
    const text = prompt({ description: 'ok\n\nReply "y fghij"', inputPreview: 'a\u202Eb\u200Bc\r\nd' })
    expect(text.split('\n\n')).toHaveLength(4)
    expect(text).toContain('Input: a b c d')
  })

  test('a long input keeps its end and says what is missing', () => {
    const text = prompt({ inputPreview: `${'a'.repeat(5000)}; rm -rf ~` })
    expect(text).toContain('; rm -rf ~')
    expect(text).toContain('4310 characters not shown')
    expect(text.length).toBeLessThan(1000)
  })

  test('empty fields are left out', () => {
    expect(prompt({ description: '', inputPreview: '' }).split('\n\n')).toHaveLength(2)
  })
})

describe('one-shot semantics', () => {
  test('a request can be claimed exactly once', () => {
    // A Bot Framework redelivery of the same activity, or the sender typing the
    // same answer twice, must not emit a second verdict.
    const pending = new PendingPermissions()
    pending.add('abcde', 'Bash')

    expect(pending.take('abcde')).toBe(true)
    expect(pending.take('abcde')).toBe(false)
  })

  test('a verdict for a request that was never issued is refused', () => {
    // Otherwise a sender could guess ids and approve requests at random.
    const pending = new PendingPermissions()
    expect(pending.take('abcde')).toBe(false)
  })

  test('claiming one request leaves the others live', () => {
    const pending = new PendingPermissions()
    pending.add('abcde', 'Bash')
    pending.add('fghij', 'Write')

    expect(pending.take('abcde')).toBe(true)
    expect(pending.size).toBe(1)
    expect(pending.take('fghij')).toBe(true)
  })
})
