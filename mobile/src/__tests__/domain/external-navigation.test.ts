/**
 * External-link policy: the shell keeps its host's origin in the WebView and
 * hands everything else to the system.
 *
 * Lives under the domain test tree because it is a pure policy check; the
 * module under test is `platform/external-navigation.ts`.
 */

import { describe, expect, it } from 'vitest'

import { isExternalUrl } from '../../platform/external-navigation'

describe('isExternalUrl', () => {
  const base = 'http://127.0.0.1:3080'

  it('keeps same-origin links inside the shell', () => {
    expect(isExternalUrl('http://127.0.0.1:3080/', base)).toBe(false)
    expect(isExternalUrl('http://127.0.0.1:3080/api/sessions', base)).toBe(false)
    expect(isExternalUrl('http://127.0.0.1:3080?a=1#x', base)).toBe(false)
  })

  it('treats a different host, port or scheme as external', () => {
    expect(isExternalUrl('http://127.0.0.2:3080/', base)).toBe(true)
    expect(isExternalUrl('http://127.0.0.1:3081/', base)).toBe(true)
    expect(isExternalUrl('https://127.0.0.1:3080/', base)).toBe(true)
  })

  it('compares the effective port, so an omitted default matches', () => {
    expect(isExternalUrl('http://example.com:80/x', 'http://example.com')).toBe(false)
    expect(isExternalUrl('https://example.com/x', 'https://example.com:443')).toBe(false)
    expect(isExternalUrl('http://example.com:81/x', 'http://example.com')).toBe(true)
  })

  it('treats in-page-only schemes as internal', () => {
    expect(isExternalUrl('about:blank', base)).toBe(false)
    expect(isExternalUrl('data:text/html,<p>x</p>', base)).toBe(false)
    expect(isExternalUrl('blob:http://127.0.0.1:3080/abc', base)).toBe(false)
  })

  it('treats non-navigational schemes as external', () => {
    expect(isExternalUrl('mailto:someone@example.com', base)).toBe(true)
    expect(isExternalUrl('tel:+123', base)).toBe(true)
    expect(isExternalUrl('intent://scan/#Intent;scheme=zxing;end', base)).toBe(true)
  })

  it('treats malformed or relative targets as external', () => {
    expect(isExternalUrl('/relative/path', base)).toBe(true)
    expect(isExternalUrl('not a url at all', base)).toBe(true)
    expect(isExternalUrl('http://127.0.0.1:3080', 'not a base')).toBe(true)
  })
})
