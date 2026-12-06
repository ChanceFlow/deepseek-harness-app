/**
 * The one place notification copy is composed.
 *
 * Both the in-app banner and the system notification call these helpers, so the
 * two surfaces cannot drift apart. The rule is result first, then the subject:
 * the title says what the user gained ("New reply"), the body names the session
 * and the disambiguators that actually add information.
 *
 * Copy resolves through i18next at call time, so an in-app language switch
 * reaches the next notification without a process restart.
 */

import { t } from '../i18n'
import type {
  AppNotificationEvent,
  AppNotificationKind,
  WorkingSessionDecision,
} from '../domain'
import type {
  KeepAliveNotificationCopy,
  NotificationChannelsCopy,
  NotificationPost,
  WorkNotificationPost,
} from '../platform/contracts'
import {
  pendingNotificationId,
  pendingNotificationTag,
  workingNotificationId,
  workingNotificationTag,
} from './notification-key'

/** One notification's rendered copy. */
export interface NotificationCopy {
  readonly title: string
  readonly body: string
}

/** The Android channel one transient kind posts on. */
export type NotificationChannelId = 'turns' | 'pending'

/**
 * Title and body for one transient event.
 *
 * @param event - the event to render.
 * @returns the copy.
 */
export function notificationCopy(event: AppNotificationEvent): NotificationCopy {
  return {
    title: notificationTitle(event.kind),
    body: notificationBody(event),
  }
}

/**
 * The title one kind wears: the result, not the subject.
 *
 * @param kind - the event kind.
 * @returns the localized title.
 */
export function notificationTitle(kind: AppNotificationKind): string {
  switch (kind) {
    case 'selectedTurnComplete':
    case 'otherTurnComplete':
      return t('turnCompleteTitle')
    case 'turnFailed':
      return t('notificationFailedTitle')
    case 'turnStopped':
      return t('notificationStoppedTitle')
    case 'approvalRequested':
      return t('approvalRequestedTitle')
    case 'planReviewRequested':
      return t('planReviewRequestedTitle')
  }
}

/**
 * The body: the subject line plus the reply's opening line when the completion
 * probe read one. A preview only ever accompanies a finished reply: a failed or
 * stopped turn has none to show.
 *
 * @param event - the event to render.
 * @returns the localized body.
 */
export function notificationBody(event: AppNotificationEvent): string {
  const subject = notificationBodyLine({
    sessionTitle: event.sessionTitle,
    sessionContext: event.sessionContext,
    hostLabel: event.hostLabel,
  })
  const preview = event.replyPreview
  if (preview === null || preview === '') return subject
  if (event.kind === 'turnFailed' || event.kind === 'turnStopped') return subject
  return `${subject}\n${preview}`
}

/**
 * The body every notification carries: the quoted session title plus the
 * disambiguators that actually add information.
 *
 * Each optional segment is omitted when absent rather than rendering an empty
 * separator.
 *
 * @param params.sessionTitle - the session's display title.
 * @param params.sessionContext - the workspace label, when it adds information.
 * @param params.hostLabel - the registry's name for the backend.
 * @returns the joined body line.
 */
export function notificationBodyLine(params: {
  readonly sessionTitle: string
  readonly sessionContext?: string | null
  readonly hostLabel?: string | null
}): string {
  const parts = [notificationSubject(params.sessionTitle)]
  const context = params.sessionContext ?? ''
  if (context !== '') parts.push(context)
  const host = params.hostLabel ?? ''
  if (host !== '') parts.push(host)
  return parts.join(' · ')
}

/**
 * The quoted session title shown inside every body.
 *
 * @param sessionTitle - the session's display title.
 * @returns the localized quoted subject.
 */
export function notificationSubject(sessionTitle: string): string {
  return t('notificationSubject', { session: sessionTitle })
}

/** The body of a session that is currently replying. */
export function workingNotificationBody(): string {
  return t('workingNotificationBody')
}

/** The body of a session waiting on an approval. */
export function waitingApprovalBody(): string {
  return t('waitingApprovalBody')
}

/** The body of a session waiting on a plan review. */
export function waitingPlanReviewBody(): string {
  return t('waitingPlanReviewBody')
}

/** The body of a session waiting on a free-form answer. */
export function waitingAnswerBody(): string {
  return t('waitingAnswerBody')
}

/**
 * Title and body for one ongoing/done decision.
 *
 * The done notice wears the same title/body convention the transient
 * turn-complete post does: one fact, one wording, whichever lands first.
 *
 * @param decision - the desired per-session state.
 * @returns the copy.
 */
export function workingSessionCopy(decision: WorkingSessionDecision): NotificationCopy {
  if (decision.state === 'done') {
    return {
      title: t('turnCompleteTitle'),
      body: notificationBodyLine({
        sessionTitle: decision.sessionTitle,
        sessionContext: decision.sessionContext,
        hostLabel: decision.hostLabel,
      }),
    }
  }
  return { title: decision.sessionTitle, body: workingSessionBody(decision) }
}

/**
 * The body for one working/waiting decision: the waiting substate names what
 * the session waits on; a working row says it is replying.
 *
 * @param decision - the desired state.
 * @returns the localized body.
 */
export function workingSessionBody(decision: WorkingSessionDecision): string {
  if (decision.state === 'waiting' && decision.pending !== null) {
    switch (decision.pending) {
      case 'approval':
        return waitingApprovalBody()
      case 'planReview':
        return waitingPlanReviewBody()
      case 'question':
        return waitingAnswerBody()
    }
  }
  return workingNotificationBody()
}

/**
 * The channel one transient kind posts on: `pending` for the interactions that
 * wait on the user, `turns` for finished turns.
 *
 * @param kind - the event kind.
 * @returns the Android channel id.
 */
export function notificationChannelFor(kind: AppNotificationKind): NotificationChannelId {
  switch (kind) {
    case 'approvalRequested':
    case 'planReviewRequested':
      return 'pending'
    case 'selectedTurnComplete':
    case 'otherTurnComplete':
    case 'turnFailed':
    case 'turnStopped':
      return 'turns'
  }
}

/**
 * The channel's display name for one kind.
 *
 * @param kind - the event kind.
 * @returns the localized channel name.
 */
export function notificationChannelNameFor(kind: AppNotificationKind): string {
  return notificationChannelFor(kind) === 'pending' ? t('needsInputChannel') : t('turnCompletionChannel')
}

/**
 * The channel's description for one kind.
 *
 * @param kind - the event kind.
 * @returns the localized channel description.
 */
export function notificationChannelDescriptionFor(kind: AppNotificationKind): string {
  return notificationChannelFor(kind) === 'pending'
    ? t('needsInputChannelDescription')
    : t('turnCompletionChannelDescription')
}

/**
 * The localized channel metadata the native notifier creates.
 *
 * @returns the three channels' names and descriptions.
 */
export function notificationChannelsCopy(): NotificationChannelsCopy {
  return {
    workingChannelName: t('workingChannel'),
    workingChannelDescription: t('workingChannelDescription'),
    turnsChannelName: t('turnCompletionChannel'),
    turnsChannelDescription: t('turnCompletionChannelDescription'),
    pendingChannelName: t('needsInputChannel'),
    pendingChannelDescription: t('needsInputChannelDescription'),
  }
}

/**
 * The keep-alive foreground-service notification copy.
 *
 * @returns the localized copy the platform passes to its notification builder.
 */
export function keepAliveCopy(): KeepAliveNotificationCopy {
  return {
    title: t('keepAliveNotificationTitle'),
    text: t('keepAliveNotificationBody'),
    channelName: t('keepAliveChannelName'),
    channelDescription: t('keepAliveChannelDescription'),
  }
}

/**
 * Build the fully addressed native post for one transient event.
 *
 * Turn completions address the session's deterministic work row, so one
 * finished turn produces one notification instead of a working row plus a
 * separate completion row. Approvals and reviews address the session's
 * deterministic pending row.
 *
 * @param event - the event to post.
 * @returns the native post.
 */
export function notificationPostFor(event: AppNotificationEvent): NotificationPost {
  const channel = notificationChannelFor(event.kind)
  const copy = notificationCopy(event)
  const pending = channel === 'pending'
  return {
    kind: event.kind,
    backendId: event.backendId,
    sessionId: event.sessionId,
    target: { backendId: event.backendId, sessionId: event.sessionId },
    channel,
    channelName: notificationChannelNameFor(event.kind),
    channelDescription: notificationChannelDescriptionFor(event.kind),
    title: copy.title,
    body: copy.body,
    priority: pending ? 'high' : 'default',
    category: pending ? 'reminder' : 'message',
    groupKey: `host:${event.backendId}`,
    tag: pending
      ? pendingNotificationTag(event.backendId, event.sessionId)
      : workingNotificationTag(event.backendId, event.sessionId),
    id: pending
      ? pendingNotificationId(event.backendId, event.sessionId)
      : workingNotificationId(event.backendId, event.sessionId),
  }
}

/**
 * Build the native post for one ongoing or promoted-done decision.
 *
 * @param backendId - the backend that owns the session.
 * @param work - the desired state.
 * @returns the native post.
 */
export function workNotificationPostFor(
  backendId: string,
  work: WorkingSessionDecision,
): WorkNotificationPost {
  const done = work.state === 'done'
  const copy = workingSessionCopy(work)
  return {
    backendId,
    sessionId: work.sessionId,
    state: work.state === 'done' ? 'done' : work.state === 'waiting' ? 'waiting' : 'working',
    target: { backendId, sessionId: work.sessionId },
    channel: done ? 'turns' : 'working',
    channelName: done ? t('turnCompletionChannel') : t('workingChannel'),
    channelDescription: done ? t('turnCompletionChannelDescription') : t('workingChannelDescription'),
    title: copy.title,
    body: copy.body,
    ongoing: !done,
    priority: done ? 'default' : 'low',
    category: done ? 'message' : 'progress',
    groupKey: `host:${backendId}`,
    tag: workingNotificationTag(backendId, work.sessionId),
    id: workingNotificationId(backendId, work.sessionId),
  }
}
