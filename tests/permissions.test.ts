import { describe, expect, test } from 'bun:test'
import { parseVerdict, PendingPermissions, permissionPrompt } from '../src/permissions.js'

describe('verdict grammar', () => {
  test('the four accepted forms parse', () => {
    expect(parseVerdict('y abcde')).toEqual({ requestId: 'abcde', behavior: 'allow' })
    expect(parseVerdict('yes abcde')).toEqual({ requestId: 'abcde', behavior: 'allow' })
    expect(parseVerdict('n abcde')).toEqual({ requestId: 'abcde', behavior: 'deny' })
    expect(parseVerdict('no abcde')).toEqual({ requestId: 'abcde', behavior: 'deny' })
  })

  test('phone keyboards capitalize, so case is ignored', () => {
    expect(parseVerdict('Y ABCDE')).toEqual({ requestId: 'abcde', behavior: 'allow' })
  })

  test('surrounding whitespace is tolerated', () => {
    expect(parseVerdict('  y abcde  ')).toEqual({ requestId: 'abcde', behavior: 'allow' })
  })

  test('a bare yes is conversation, not a verdict', () => {
    // This is the load-bearing case: swallowing it would both lose a message
    // and grant a permission the sender never named.
    expect(parseVerdict('yes')).toBeUndefined()
    expect(parseVerdict('no')).toBeUndefined()
    expect(parseVerdict('yes please')).toBeUndefined()
  })

  test('chatter around a code does not count', () => {
    expect(parseVerdict('yes abcde do it')).toBeUndefined()
    expect(parseVerdict('I think yes abcde')).toBeUndefined()
  })

  test("'l' is excluded from the alphabet so it cannot be read as '1'", () => {
    expect(parseVerdict('y abcdl')).toBeUndefined()
    expect(parseVerdict('y abcd1')).toBeUndefined()
  })

  test('the id is exactly five letters', () => {
    expect(parseVerdict('y abcd')).toBeUndefined()
    expect(parseVerdict('y abcdef')).toBeUndefined()
  })

  test('a maybe is not a verdict', () => {
    expect(parseVerdict('maybe abcde')).toBeUndefined()
    expect(parseVerdict('yep abcde')).toBeUndefined()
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
