/**
 * Notification copy and addressing: localized wording, the result-first rule,
 * the preview carve-out, the deterministic row identities and the native post
 * shapes.
 */

import { beforeAll, describe, expect, it } from 'vitest'

import type { AppNotificationEvent, WorkingSessionDecision } from '../../domain'
import { setLocale } from '../../i18n'
import {
  keepAliveCopy,
  notificationBodyLine,
  notificationChannelDescriptionFor,
  notificationChannelFor,
  notificationChannelNameFor,
  notificationChannelsCopy,
  notificationCopy,
  notificationPostFor,
  notificationSubject,
  notificationTitle,
  waitingAnswerBody,
  waitingApprovalBody,
  waitingPlanReviewBody,
  workingNotificationBody,
  workingSessionCopy,
  workNotificationPostFor,
} from '../../notifications/notification-copy'
import {
  pendingNotificationId,
  pendingNotificationTag,
  workingNotificationId,
  workingNotificationTag,
} from '../../notifications/notification-key'

beforeAll(async () => {
  await setLocale('en')
})

/** One event with just the kind varied. */
function event(kind: AppNotificationEvent['kind'], overrides: Partial<AppNotificationEvent> = {}): AppNotificationEvent {
  return {
    kind,
    backendId: 'b1',
    sessionId: 's1',
    sessionTitle: 'Fix it',
    sessionContext: 'proj',
    replyPreview: null,
    hostLabel: 'Laptop',
    ...overrides,
  }
}

/** One working decision with just the state varied. */
function decision(overrides: Partial<WorkingSessionDecision> = {}): WorkingSessionDecision {
  return {
    sessionId: 's1',
    sessionTitle: 'Fix it',
    state: 'working',
    sessionContext: null,
    hostLabel: null,
    pending: null,
    ...overrides,
  }
}

describe('transient copy', () => {
  it('titles by result', () => {
    expect(notificationTitle('otherTurnComplete')).toBe('New reply')
    expect(notificationTitle('selectedTurnComplete')).toBe('New reply')
    expect(notificationTitle('turnFailed')).toBe('Reply failed')
    expect(notificationTitle('turnStopped')).toBe('Reply stopped')
    expect(notificationTitle('approvalRequested')).toBe('Approval needed')
    expect(notificationTitle('planReviewRequested')).toBe('Plan ready')
  })

  it('joins only the disambiguators that add information', () => {
    expect(notificationSubject('Fix it')).toBe('“Fix it”')
    expect(notificationBodyLine({ sessionTitle: 'Fix it' })).toBe('“Fix it”')
    expect(
      notificationBodyLine({ sessionTitle: 'Fix it', sessionContext: 'proj', hostLabel: 'Laptop' }),
    ).toBe('“Fix it” · proj · Laptop')
    expect(
      notificationBodyLine({ sessionTitle: 'Fix it', sessionContext: '', hostLabel: '' }),
    ).toBe('“Fix it”')
  })

  it('appends the reply preview only to a finished reply', () => {
    expect(notificationCopy(event('otherTurnComplete', { replyPreview: 'first line' }))).toEqual({
      title: 'New reply',
      body: '“Fix it” · proj · Laptop\nfirst line',
    })
    // Failed and stopped turns have no finished reply to preview.
    expect(notificationCopy(event('turnFailed', { replyPreview: 'first line' })).body).toBe(
      '“Fix it” · proj · Laptop',
    )
    expect(notificationCopy(event('turnStopped', { replyPreview: 'first line' })).body).toBe(
      '“Fix it” · proj · Laptop',
    )
    expect(notificationCopy(event('otherTurnComplete', { replyPreview: '' })).body).toBe(
      '“Fix it” · proj · Laptop',
    )
  })
})

describe('ongoing copy', () => {
  it('uses the session title for working/waiting and the result for done', () => {
    expect(workingSessionCopy(decision())).toEqual({
      title: 'Fix it',
      body: 'Replying',
    })
    expect(workingSessionCopy(decision({ state: 'waiting', pending: 'approval' }))).toEqual({
      title: 'Fix it',
      body: waitingApprovalBody(),
    })
    expect(workingSessionCopy(decision({ state: 'waiting', pending: 'planReview' })).body).toBe(
      waitingPlanReviewBody(),
    )
    expect(workingSessionCopy(decision({ state: 'waiting', pending: 'question' })).body).toBe(
      waitingAnswerBody(),
    )
    expect(workingSessionCopy(decision({ state: 'done', sessionContext: 'proj' }))).toEqual({
      title: 'New reply',
      body: '“Fix it” · proj',
    })
    expect(workingNotificationBody()).toBe('Replying')
  })
})

describe('channels and keep-alive copy', () => {
  it('routes turn kinds to turns and interactions to pending', () => {
    for (const kind of [
      'selectedTurnComplete',
      'otherTurnComplete',
      'turnFailed',
      'turnStopped',
    ] as const) {
      expect(notificationChannelFor(kind)).toBe('turns')
      expect(notificationChannelNameFor(kind)).toBe('New replies')
      expect(notificationChannelDescriptionFor(kind)).toBe(
        'Notifies when a session gets a new reply.',
      )
    }
    for (const kind of ['approvalRequested', 'planReviewRequested'] as const) {
      expect(notificationChannelFor(kind)).toBe('pending')
      expect(notificationChannelNameFor(kind)).toBe('Needs your input')
    }
  })

  it('renders the channel metadata and keep-alive copy', () => {
    expect(notificationChannelsCopy()).toEqual({
      workingChannelName: 'In progress',
      workingChannelDescription:
        'A silent, persistent notice while a session is replying or waiting on you.',
      turnsChannelName: 'New replies',
      turnsChannelDescription: 'Notifies when a session gets a new reply.',
      pendingChannelName: 'Needs your input',
      pendingChannelDescription:
        'Notifies when a session is waiting on your approval, plan review, or answer.',
    })
    expect(keepAliveCopy()).toEqual({
      title: 'Staying connected',
      text: 'Background work is still running; you will be notified when it finishes.',
      channelName: 'Background connection',
      channelDescription: 'Keeps the connection to your host open while agent work is in flight.',
    })
  })
})

describe('deterministic identities', () => {
  it('hashes the stable backend/session key', () => {
    expect(workingNotificationTag('b1', 's1')).toBe('b1/s1')
    expect(pendingNotificationTag('b1', 's1')).toBe('b1/s1/pending')
    // Regression values computed with FNV-1a over UTF-8 bytes (Dart parity).
    expect(workingNotificationId('b1', 's1')).toBe(449_815_053)
    expect(pendingNotificationId('b1', 's1')).toBe(1_157_486_345)
    expect(workingNotificationId('default', 'session-42')).toBe(1_435_270_090)
    // Multi-byte input exercises the hand-rolled UTF-8 encoder.
    expect(workingNotificationId('默认', 's1')).toBe(239_136_328)
  })

  it('stays stable across calls and distinct between row families', () => {
    expect(workingNotificationId('b1', 's1')).toBe(workingNotificationId('b1', 's1'))
    expect(workingNotificationId('b1', 's1')).not.toBe(pendingNotificationId('b1', 's1'))
    // Positive int32, so it never looks like an error sentinel.
    expect(workingNotificationId('b1', 's1')).toBeGreaterThan(0)
    expect(workingNotificationId('b1', 's1')).toBeLessThanOrEqual(0x7fffffff)
  })
})

describe('native post shapes', () => {
  it('addresses a turn completion on the session work row', () => {
    const post = notificationPostFor(event('otherTurnComplete', { replyPreview: 'line' }))
    expect(post).toMatchObject({
      kind: 'otherTurnComplete',
      target: { backendId: 'b1', sessionId: 's1' },
      channel: 'turns',
      channelName: 'New replies',
      title: 'New reply',
      priority: 'default',
      category: 'message',
      groupKey: 'host:b1',
      tag: 'b1/s1',
      id: workingNotificationId('b1', 's1'),
    })
    expect(post.body).toContain('line')
  })

  it('addresses an interaction on the pending row with high priority', () => {
    const post = notificationPostFor(event('approvalRequested'))
    expect(post).toMatchObject({
      kind: 'approvalRequested',
      channel: 'pending',
      channelName: 'Needs your input',
      priority: 'high',
      category: 'reminder',
      tag: 'b1/s1/pending',
      id: pendingNotificationId('b1', 's1'),
    })
  })

  it('builds ongoing and done work posts with the right flags', () => {
    const working = workNotificationPostFor(
      'b1',
      decision({ state: 'waiting', pending: 'approval' }),
    )
    expect(working).toMatchObject({
      state: 'waiting',
      channel: 'working',
      channelName: 'In progress',
      title: 'Fix it',
      body: waitingApprovalBody(),
      ongoing: true,
      priority: 'low',
      category: 'progress',
      tag: 'b1/s1',
      id: workingNotificationId('b1', 's1'),
    })

    const done = workNotificationPostFor('b1', decision({ state: 'done' }))
    expect(done).toMatchObject({
      state: 'done',
      channel: 'turns',
      title: 'New reply',
      ongoing: false,
      priority: 'default',
      category: 'message',
    })

    const running = workNotificationPostFor('b1', decision({ state: 'working' }))
    expect(running.state).toBe('working')
  })
})
