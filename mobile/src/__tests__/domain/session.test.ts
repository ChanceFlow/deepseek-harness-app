/**
 * Session labeling and the reply-preview rule: the exact label fallback chain
 * and the fence-stripping, surrogate-safe 80-character clip the Flutter
 * completion probe applies.
 */

import { describe, expect, it } from 'vitest'

import {
  clipReplyPreview,
  displaySessionTitle,
  kReplyPreviewLimit,
  workspaceContextFor,
  workspaceLabel,
} from '../../domain'
import { sessionRow } from './fixtures'

describe('workspace labels', () => {
  it('returns the last non-empty path segment', () => {
    expect(workspaceLabel('/home/user/project')).toBe('project')
    expect(workspaceLabel('/home/user/project/')).toBe('project')
    expect(workspaceLabel('C:\\Users\\me\\proj')).toBe('proj')
    expect(workspaceLabel('/')).toBeNull()
    expect(workspaceLabel('')).toBeNull()
    expect(workspaceLabel(null)).toBeNull()
  })

  it('omits the workspace label when it repeats the display title', () => {
    expect(workspaceContextFor('Proj', '/home/me/Proj')).toBeNull()
    expect(workspaceContextFor('', '/home/me/Proj')).toBeNull()
    expect(workspaceContextFor('Other', '/home/me/Proj')).toBe('Proj')
    expect(workspaceContextFor('Other', null)).toBeNull()
  })
})

describe('displaySessionTitle', () => {
  it('prefers the durable title, trimmed', () => {
    expect(displaySessionTitle(sessionRow({ id: 's', title: '  Build the app ' }))).toBe(
      'Build the app',
    )
  })

  it('falls back to the workspace basename, then the context, then the id', () => {
    expect(
      displaySessionTitle(
        sessionRow({ id: 's', title: '   ', workspaceLabel: 'proj', workspaceContext: null }),
      ),
    ).toBe('proj')
    expect(
      displaySessionTitle(
        sessionRow({ id: 's', title: '', workspaceContext: 'proj' }),
      ),
    ).toBe('proj')
    expect(displaySessionTitle(sessionRow({ id: 'session-42' }))).toBe('session-42')
  })
})

describe('clipReplyPreview', () => {
  it('returns the first non-empty, non-fence line trimmed', () => {
    expect(clipReplyPreview('  hello world  ')).toBe('hello world')
    expect(clipReplyPreview('\n\n  first line  \nsecond line\n')).toBe('first line')
    expect(clipReplyPreview('   ')).toBeNull()
    expect(clipReplyPreview('')).toBeNull()
  })

  it('strips one enclosing code fence', () => {
    expect(clipReplyPreview('```ts\nconst value = 1\n```')).toBe('const value = 1')
    expect(clipReplyPreview('~~~\nplain\n~~~')).toBe('plain')
    // A fence without a matching closer is still skipped line by line.
    expect(clipReplyPreview('```\nonly line')).toBe('only line')
    expect(clipReplyPreview('```\n```')).toBeNull()
  })

  it('caps a long line with an ellipsis', () => {
    const preview = clipReplyPreview('a'.repeat(100))
    expect(preview).not.toBeNull()
    expect(preview?.endsWith('…')).toBe(true)
    expect(preview?.length).toBe(kReplyPreviewLimit)
    // At the limit exactly nothing is cut.
    expect(clipReplyPreview('b'.repeat(kReplyPreviewLimit))).toBe('b'.repeat(kReplyPreviewLimit))
  })

  it('never splits a surrogate pair at the cut', () => {
    const emoji = '😀'
    const line = `${'a'.repeat(78)}${emoji}${'b'.repeat(10)}`
    const preview = clipReplyPreview(line)
    expect(preview).not.toBeNull()
    expect(preview?.endsWith('…')).toBe(true)
    // The emoji was cut whole, not as a lone high surrogate.
    expect(preview?.includes('\ud83d')).toBe(false)
    expect(preview).toBe(`${'a'.repeat(78)}…`)
  })
})
