/**
 * The shell renders: one page per live host, the grabber, the empty state and
 * the theme ring.
 */

import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react-native'

import { backend, connection, renderShell } from './test-helpers'

describe('ShellRoot rendering', () => {
  it('renders the active host page through the injected builder', async () => {
    const { hostViewBuilder } = await renderShell({
      backends: [backend('a'), backend('b')],
      activeBackendId: 'b',
      connections: { a: connection('connected', 1), b: connection('connected', 2) },
    })

    expect(screen.getByTestId('standin-host-b')).toBeTruthy()
    expect(screen.getByText('page:b')).toBeTruthy()
    // With maxLive 3 both hosts hold a page.
    expect(hostViewBuilder).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }))
    expect(hostViewBuilder).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }))
  })

  it('renders the empty state when the registry has no hosts', async () => {
    await renderShell({ backends: [], activeBackendId: null })

    expect(screen.getByTestId('shell-empty')).toBeTruthy()
    expect(screen.getByText('No hosts yet')).toBeTruthy()
    expect(screen.getByText('Add host')).toBeTruthy()
  })

  it('hides the grabber when the registry is empty', async () => {
    await renderShell({ backends: [], activeBackendId: null })
    expect(screen.queryByTestId('shell-grabber')).toBeNull()
  })

  it('renders the grabber when at least one host is configured', async () => {
    await renderShell({ backends: [backend('a')] })
    expect(screen.getByTestId('shell-grabber')).toBeTruthy()
    expect(screen.getByLabelText('Pull down handle to view hosts')).toBeTruthy()
  })
})
