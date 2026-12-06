/**
 * The host drawer's geometry and its pure motion/position rules.
 *
 * The shell lays the bubble row out once and moves it with a compositor
 * transform; every number that decides *where* a page or a bubble lands lives
 * here so a unit test can prove the 1:1 drag mapping, the nearest-page commit
 * and the sweep timing without a renderer.
 */

import type { ConnectionPhase } from '../domain'
import { DshMotion } from '../theme'

/** One bubble's fixed footprint. */
export const kBubbleWidth = 108

/** One bubble's height. */
export const kBubbleHeight = 64

/** The gap between two bubbles. */
export const kBubbleGap = 8

/** One page of drag distance: the bubble width plus its gap. */
export const kBubbleStep = kBubbleWidth + kBubbleGap

/** The drawer's content height (the safe-area inset sits above it). */
export const kDrawerHeight = DshMotion.drawerHeight

/** The settings orb's diameter. */
export const kSettingsOrbSize = 40

/** The grabber's visual pill: 32 × 4. */
export const kGrabberPillWidth = 32

/** The grabber's visual pill height. */
export const kGrabberPillHeight = 4

/** The grabber's generous touch width. */
export const kGrabberHitWidth = 48

/** The grabber's generous touch height. */
export const kGrabberHitHeight = 24

/** The strip's sweep cost: a minimum, a per-page step and a ceiling. */
export const kSweepMinMs = 240
export const kSweepStepMs = 60
export const kSweepMaxMs = 600

/** How long a foreground toast stays before dismissing itself. */
export const kToastHoldMs = 4000

/** How a host's status dot reads. */
export type HostStatusTone = 'success' | 'warn' | 'muted'

/**
 * Clamp a fractional page index into the configured host range.
 *
 * @param position - the candidate index.
 * @param hostCount - how many hosts are configured.
 * @returns a value in `[0, max(0, hostCount - 1)]`.
 */
export function clampPagePosition(position: number, hostCount: number): number {
  if (hostCount <= 1) return 0
  return Math.min(hostCount - 1, Math.max(0, position))
}

/**
 * The whole page nearest one fractional position.
 *
 * @param position - the current fractional page index.
 * @param hostCount - how many hosts are configured.
 * @returns the nearest whole page, clamped into range.
 */
export function nearestPage(position: number, hostCount: number): number {
  if (hostCount <= 1) return 0
  return clampPagePosition(Math.round(position), hostCount)
}

/**
 * The page position after a horizontal drag on the bubble row.
 *
 * Dragging left (negative translation) advances to the next page; the mapping
 * is 1:1 with {@link kBubbleStep} pixels per page, clamped to the host range so
 * a fast flick cannot park the strip past either end.
 *
 * @param startPosition - the page position when the drag began.
 * @param translationX - the drag's horizontal translation in pixels.
 * @param hostCount - how many hosts are configured.
 * @returns the clamped fractional page index.
 */
export function pagePositionAfterDrag(
  startPosition: number,
  translationX: number,
  hostCount: number,
): number {
  return clampPagePosition(startPosition - translationX / kBubbleStep, hostCount)
}

/**
 * The sweep duration between two page positions.
 *
 * A short hop is always legible, a long one does not drag on:
 * `clamp(240 + 60 × distance, 240, 600)` milliseconds. Reduced motion cuts
 * instead of animating.
 *
 * @param distance - how many pages the sweep crosses (fractional accepted).
 * @param reducedMotion - whether the platform asks for reduced motion.
 * @returns the duration in milliseconds; `0` for a cut.
 */
export function sweepDurationMs(distance: number, reducedMotion: boolean): number {
  if (reducedMotion) return 0
  const span = Math.min(
    kSweepMaxMs,
    Math.max(kSweepMinMs, kSweepMinMs + kSweepStepMs * Math.abs(distance)),
  )
  return Math.round(span)
}

/**
 * How many sessions a bubble badges.
 *
 * @param activity - the host's running/waiting counts, when known.
 * @returns the total to paint, or 0 for no badge.
 */
export function activityBadgeCount(
  activity: { readonly runningCount: number; readonly waitingCount: number } | undefined,
): number {
  if (activity === undefined) return 0
  return Math.max(0, activity.runningCount + activity.waitingCount)
}

/**
 * The tone of one host's status dot.
 *
 * Waiting on the user and a reconnecting socket are both attention states; a
 * live page that is connected or still dialing reads as healthy, and everything
 * else (a sleeping page, a disabled connection) reads as muted.
 *
 * @param params.phase - the host's connection phase.
 * @param params.live - whether this host currently holds a WebView.
 * @param params.waitingCount - how many sessions are waiting on the user.
 * @returns the tone the bubble paints.
 */
export function hostStatusTone(params: {
  readonly phase: ConnectionPhase
  readonly live: boolean
  readonly waitingCount: number
}): HostStatusTone {
  if (params.waitingCount > 0) return 'warn'
  // A released (sleeping) page has nothing to be healthy about; the dot reads
  // caption until the pool builds the page again.
  if (!params.live) return 'muted'
  if (params.phase === 'reconnecting') return 'warn'
  // "Connected or live": a mounted page is a good state even while its socket
  // re-dials; only a reconnecting page reads as attention.
  return 'success'
}

/**
 * The authority (host and port) a bubble shows under its label.
 *
 * @param baseUrl - the host base URL.
 * @returns the authority, or the trimmed URL when it cannot be parsed.
 */
export function hostAuthority(baseUrl: string): string {
  try {
    const parsed = new URL(baseUrl)
    return parsed.host
  } catch {
    return baseUrl.trim()
  }
}
