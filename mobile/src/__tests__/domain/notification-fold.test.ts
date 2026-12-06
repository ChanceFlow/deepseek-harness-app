/**
 * The transient detector, the ongoing-work fold and the surface routing rule.
 */

import { describe, expect, it } from 'vitest'

import {
  announcementFor,
  foldWorkingSessions,
  NotificationDetector,
  pendingInteractionOf,
  sessionHasWorkInFlight,
  withEventFacts,
} from '../../domain'
import { sessionRow } from './fixtures'

describe('NotificationDetector', () => {
  it('seeds the first snapshot without emitting', () => {
    const detector = new NotificationDetector()
    const events = detector.fold({
      sessions: [sessionRow({ id: 's1', running: true })],
      selectedSessionId: 's1',
      backendId: 'b1',
    })
    expect(events).toEqual([])
  })

  it('emits a completion when a running session goes idle', () => {
    const detector = new NotificationDetector()
    detector.fold({
      sessions: [sessionRow({ id: 's1', running: true, title: 'Fix it' })],
      selectedSessionId: null,
      backendId: 'b1',
    })

    const events = detector.fold({
      sessions: [
        sessionRow({
          id: 's1',
          running: false,
          title: 'Fix it',
          workspaceContext: 'proj',
        }),
      ],
      selectedSessionId: null,
      backendId: 'b1',
      hostLabel: 'Laptop',
    })

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      kind: 'otherTurnComplete',
      backendId: 'b1',
      sessionId: 's1',
      sessionTitle: 'Fix it',
      sessionContext: 'proj',
      hostLabel: 'Laptop',
      replyPreview: null,
    })
  })

  it('classifies the watched session as selectedTurnComplete', () => {
    const detector = new NotificationDetector()
    detector.fold({
      sessions: [sessionRow({ id: 's1', running: true })],
      selectedSessionId: 's1',
      backendId: 'b1',
    })
    const events = detector.fold({
      sessions: [sessionRow({ id: 's1', running: false })],
      selectedSessionId: 's1',
      backendId: 'b1',
    })
    expect(events.map((event) => event.kind)).toEqual(['selectedTurnComplete'])
  })

  it('emits on a newly started approval or plan review only', () => {
    const detector = new NotificationDetector()
    detector.fold({
      sessions: [sessionRow({ id: 's1' }), sessionRow({ id: 's2', pendingInteraction: 'question' })],
      selectedSessionId: null,
      backendId: 'b1',
    })

    expect(
      detector
        .fold({
          sessions: [
            sessionRow({ id: 's1', pendingInteraction: 'approval' }),
            sessionRow({ id: 's2', pendingInteraction: 'question' }),
          ],
          selectedSessionId: null,
          backendId: 'b1',
        })
        .map((event) => event.kind),
    ).toEqual(['approvalRequested'])

    // approval -> planReview is a distinct interaction and re-announces.
    expect(
      detector
        .fold({
          sessions: [
            sessionRow({ id: 's1', pendingInteraction: 'planReview' }),
            sessionRow({ id: 's2', pendingInteraction: 'question' }),
          ],
          selectedSessionId: null,
          backendId: 'b1',
        })
        .map((event) => event.kind),
    ).toEqual(['planReviewRequested'])

    // approval -> question is not an announced interaction.
    expect(
      detector.fold({
        sessions: [
          sessionRow({ id: 's1', pendingInteraction: 'question' }),
          sessionRow({ id: 's2', pendingInteraction: 'question' }),
        ],
        selectedSessionId: null,
        backendId: 'b1',
      }),
    ).toEqual([])
  })

  it('stops tracking dropped sessions so their return is not a transition', () => {
    const detector = new NotificationDetector()
    detector.fold({
      sessions: [sessionRow({ id: 's1', running: true })],
      selectedSessionId: null,
      backendId: 'b1',
    })
    detector.fold({ sessions: [], selectedSessionId: null, backendId: 'b1' })

    expect(
      detector.fold({
        sessions: [sessionRow({ id: 's1', running: false })],
        selectedSessionId: null,
        backendId: 'b1',
      }),
    ).toEqual([])
  })

  it('re-announces nothing for an unchanged roster', () => {
    const detector = new NotificationDetector()
    const roster = [sessionRow({ id: 's1', running: true })]
    detector.fold({ sessions: roster, selectedSessionId: null, backendId: 'b1' })
    expect(detector.fold({ sessions: roster, selectedSessionId: null, backendId: 'b1' })).toEqual([])
  })
})

describe('withEventFacts', () => {
  it('re-announces the same event with a new kind and preview', () => {
    const detector = new NotificationDetector()
    detector.fold({
      sessions: [sessionRow({ id: 's1', running: true })],
      selectedSessionId: null,
      backendId: 'b1',
    })
    const [event] = detector.fold({
      sessions: [sessionRow({ id: 's1', running: false })],
      selectedSessionId: null,
      backendId: 'b1',
    })
    expect(event).toBeDefined()
    const failed = withEventFacts(event!, { kind: 'turnFailed', replyPreview: 'nope' })
    expect(failed.kind).toBe('turnFailed')
    expect(failed.replyPreview).toBe('nope')
    expect(failed.sessionId).toBe('s1')
    // An explicit null clears a preview.
    expect(withEventFacts(failed, { replyPreview: null }).replyPreview).toBeNull()
  })
})

describe('foldWorkingSessions', () => {
  it('applies the per-session priority order', () => {
    const decisions = foldWorkingSessions({
      sessions: [
        sessionRow({ id: 'blank', blank: true, running: true }),
        sessionRow({ id: 'waiting', pendingInteraction: 'approval', running: true }),
        sessionRow({ id: 'working', running: true }),
        sessionRow({ id: 'done', completed: true }),
        sessionRow({ id: 'idle' }),
      ],
      selectedSessionId: null,
      isForegrounded: false,
      hostLabel: 'Host A',
    })

    expect(decisions.map((decision) => decision.state)).toEqual([
      'gone',
      'waiting',
      'working',
      'done',
      'gone',
    ])
    expect(decisions[1]).toMatchObject({ pending: 'approval', hostLabel: 'Host A' })
  })

  it('suppresses the watched session while foregrounded, but not its done notice', () => {
    const decisions = foldWorkingSessions({
      sessions: [
        sessionRow({ id: 'watching-running', running: true }),
        sessionRow({ id: 'watching-waiting', pendingInteraction: 'planReview' }),
        sessionRow({ id: 'watching-done', completed: true }),
      ],
      selectedSessionId: 'watching-running',
      isForegrounded: true,
    })
    expect(decisions[0]?.state).toBe('gone')

    // The pending base case: a different watched id would suppress, but this
    // one waits while the app is in front — also suppressed.
    const waiting = foldWorkingSessions({
      sessions: [sessionRow({ id: 's', pendingInteraction: 'planReview' })],
      selectedSessionId: 's',
      isForegrounded: true,
    })
    expect(waiting[0]?.state).toBe('gone')

    // done is exempt from the suppression rule.
    expect(decisions[2]?.state).toBe('done')
  })

  it('does not suppress anything while backgrounded', () => {
    const decisions = foldWorkingSessions({
      sessions: [sessionRow({ id: 's', running: true })],
      selectedSessionId: 's',
      isForegrounded: false,
    })
    expect(decisions[0]?.state).toBe('working')
  })
})

describe('sessionHasWorkInFlight', () => {
  it('counts running and waiting sessions, never a blank placeholder', () => {
    expect(sessionHasWorkInFlight(sessionRow({ id: 'a', running: true }))).toBe(true)
    expect(
      sessionHasWorkInFlight(sessionRow({ id: 'a', pendingInteraction: 'question' })),
    ).toBe(true)
    expect(sessionHasWorkInFlight(sessionRow({ id: 'a' }))).toBe(false)
    expect(sessionHasWorkInFlight(sessionRow({ id: 'a', blank: true, running: true }))).toBe(false)
  })
})

describe('announcementFor', () => {
  it('always posts to the shade; the banner only while foregrounded', () => {
    const event = {
      kind: 'otherTurnComplete' as const,
      backendId: 'b1',
      sessionId: 's1',
      sessionTitle: 's',
      sessionContext: null,
      replyPreview: null,
      hostLabel: null,
    }
    expect(announcementFor(event, false)).toEqual({ system: true, toast: false })
    expect(announcementFor(event, true)).toEqual({ system: true, toast: true })
    // The watched session's own completion stays off the banner.
    expect(announcementFor({ ...event, kind: 'selectedTurnComplete' }, true)).toEqual({
      system: true,
      toast: false,
    })
    // Failures and interactions banner while foregrounded.
    for (const kind of ['turnFailed', 'turnStopped', 'approvalRequested', 'planReviewRequested'] as const) {
      expect(announcementFor({ ...event, kind }, true)).toEqual({ system: true, toast: true })
    }
  })

  it('maps the interaction kinds and only them', () => {
    expect(pendingInteractionOf('approvalRequested')).toBe('approval')
    expect(pendingInteractionOf('planReviewRequested')).toBe('planReview')
    expect(pendingInteractionOf('turnStopped')).toBeNull()
    expect(pendingInteractionOf('selectedTurnComplete')).toBeNull()
  })
})
