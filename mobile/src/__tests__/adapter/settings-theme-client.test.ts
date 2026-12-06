/**
 * The host `ui-theme` preference over `settings/describe` + `settings/mutate`.
 *
 * The describe/mutate envelopes are the reference settings controller's
 * (`SettingsDescribeValue`, `SettingsNamespaceView`), and the write carries the
 * full `{ ns, ops, expectedRevision }` argument set the Typert dispatcher
 * expects.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  SettingsThemeClient,
  readThemeSettings,
  writeThemeSetting,
  type ThemeSettingsSnapshot,
} from '../../adapter/settings-theme-client'
import { createRpcCaller } from '../../adapter/rpc'
import { callArgs, FakeRpc, rpcError, rpcOk, type RecordedCall } from './fixtures'

function namespace(preference: string | null, revision: number): Record<string, unknown> {
  return {
    ns: 'ui-theme',
    schema: { type: 'object' },
    value: preference === null ? {} : { preference },
    autoGenerate: false,
    applies: 'live',
    secrets: [],
    revision,
  }
}

function describeValue(
  preference: string | null,
  revision: number,
  writable = true,
): Record<string, unknown> {
  return {
    writable,
    hasDocument: true,
    namespaces: preference === null && revision < 0 ? [] : [namespace(preference, revision)],
  }
}

const clients: SettingsThemeClient[] = []

afterEach(() => {
  for (const client of clients.splice(0, clients.length)) client.dispose()
})

describe('readThemeSettings', () => {
  it('reads the exposed preference, revision and writability', async () => {
    const rpc = new FakeRpc(() => rpcOk(describeValue('dark', 4)))
    await expect(readThemeSettings(createRpcCaller(rpc))).resolves.toEqual({
      preference: 'dark',
      revision: 4,
      exposed: true,
      writable: true,
    } satisfies ThemeSettingsSnapshot)
    expect(rpc.calls[0]?.endpoint).toBe('settings/describe')
    expect(callArgs(rpc.calls[0] as RecordedCall)).toEqual({})
  })

  it('falls back to system when the namespace is absent', async () => {
    const rpc = new FakeRpc(() => rpcOk(describeValue(null, -1)))
    await expect(readThemeSettings(createRpcCaller(rpc))).resolves.toEqual({
      preference: 'system',
      revision: null,
      exposed: false,
      writable: true,
    })
  })

  it('falls back to system for an unknown stored value', async () => {
    const rpc = new FakeRpc(() => rpcOk(describeValue('sepia', 2)))
    await expect(readThemeSettings(createRpcCaller(rpc))).resolves.toMatchObject({
      preference: 'system',
      exposed: true,
      revision: 2,
    })
  })

  it('propagates a refused describe as a coded error', async () => {
    const rpc = new FakeRpc(() => rpcError('gateway/internal', 'settings service is absent'))
    await expect(readThemeSettings(createRpcCaller(rpc))).rejects.toMatchObject({
      code: 'gateway/internal',
    })
  })
})

describe('writeThemeSetting', () => {
  it('writes one path op with the described revision as the CAS guard', async () => {
    const rpc = new FakeRpc(() => rpcOk(namespace('light', 5)))
    await expect(writeThemeSetting(createRpcCaller(rpc), 'light', 4)).resolves.toEqual({
      preference: 'light',
      revision: 5,
      exposed: true,
    })
    expect(callArgs(rpc.calls[0] as RecordedCall)).toEqual({
      ns: 'ui-theme',
      ops: [{ op: 'set', path: ['preference'], value: 'light' }],
      expectedRevision: 4,
    })
  })

  it('omits expectedRevision when the revision is unknown', async () => {
    const rpc = new FakeRpc(() => rpcOk(namespace('system', 1)))
    await writeThemeSetting(createRpcCaller(rpc), 'system', null)
    expect(callArgs(rpc.calls[0] as RecordedCall)).not.toHaveProperty('expectedRevision')
  })
})

describe('SettingsThemeClient', () => {
  it('reads on construction and publishes the snapshot', async () => {
    const rpc = new FakeRpc(() => rpcOk(describeValue('dark', 3)))
    const client = new SettingsThemeClient(createRpcCaller(rpc))
    clients.push(client)
    await vi.waitFor(() => {
      expect(client.getState()).toMatchObject({
        preference: 'dark',
        revision: 3,
        exposed: true,
        writable: true,
        loading: false,
        saving: false,
        failed: false,
      })
    })
  })

  it('optimistically selects, writes with the CAS guard, and confirms with a fresh describe', async () => {
    let written = 'dark'
    const rpc = new FakeRpc((endpoint, payload) => {
      if (endpoint === 'settings/describe') return rpcOk(describeValue(written, written === 'dark' ? 4 : 5))
      const args = callArgs({ channel: '/api', endpoint, payload, signal: undefined })
      expect(args.expectedRevision).toBe(4)
      written = 'light'
      return rpcOk(namespace('light', 5))
    })
    const client = new SettingsThemeClient(createRpcCaller(rpc))
    clients.push(client)
    await vi.waitFor(() => expect(client.getState().loading).toBe(false))

    const states: string[] = []
    client.subscribe((state) => {
      states.push(`${state.preference}:${state.saving}:${state.failed}`)
    })
    await client.select('light')

    expect(states).toContain('light:true:false')
    expect(client.getState()).toMatchObject({
      preference: 'light',
      revision: 5,
      saving: false,
      failed: false,
    })
    expect(rpc.calls.map((call) => call.endpoint)).toEqual([
      'settings/describe',
      'settings/mutate',
      'settings/describe',
    ])
  })

  it('reverts an optimistic selection when the host refuses the stale revision', async () => {
    const rpc = new FakeRpc((endpoint) =>
      endpoint === 'settings/describe'
        ? rpcOk(describeValue('dark', 4))
        : rpcError('settings/conflict', 'revision moved', { ns: 'ui-theme', expected: 4, actual: 5 }),
    )
    const client = new SettingsThemeClient(createRpcCaller(rpc))
    clients.push(client)
    await vi.waitFor(() => expect(client.getState().loading).toBe(false))

    await client.select('light')
    expect(client.getState()).toMatchObject({
      preference: 'dark',
      revision: 4,
      saving: false,
      failed: true,
    })
  })

  it('marks a failed read rather than pretending a stored value existed', async () => {
    const rpc = new FakeRpc(() => rpcError('gateway/internal', 'not available'))
    const client = new SettingsThemeClient(createRpcCaller(rpc))
    clients.push(client)
    await vi.waitFor(() => expect(client.getState().failed).toBe(true))
    expect(client.getState()).toMatchObject({
      preference: 'system',
      exposed: false,
      writable: false,
      loading: false,
    })
  })
})
