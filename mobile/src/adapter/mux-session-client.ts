/**
 * One enabled backend's live session roster over `/api/remote.mux`.
 *
 * The Gateway mux carries three long-lived logical streams on one socket:
 *
 * - `workspace/follow` — the Workspace roster and the registry-global archive
 *   set, which is the only source of a session's `archived` fact and of the
 *   workspace path behind `workspaceContext`.
 * - `session/control` — the Host-wide Session projection baseline and its live
 *   projection updates (`title`, `sessionListMetadata`).
 * - `$events` — forwarded Host events (`api-session/status`, `added`,
 *   `removed`, `activity`, `error`) plus the pending interactive waterfalls
 *   (`approval/request`, `user-questions/request`) and their `cancel`
 *   lifetime. The `ready` frame of this stream is the generation handshake and
 *   carries the Host's `home`.
 *
 * The upstream Connection client owns the socket, readiness and reconnect
 * loop. This class supplies the generation source (the mux handshake and frame
 * fold) and publishes neutral domain state: connection state and the roster.
 */

import type {
  ConnectionHostInfo,
  ConnectionLoop,
} from '@deepseek-ai/dsh-client-connection/client'
import { parseRemoteStreamServerMessage, type RemoteStreamServerMessage } from '@deepseek-ai/dsh-api-gateway/stream-protocol'

import {
  kInitialConnectionState,
  type ConnectionPhase,
  type ConnectionState,
  type HostDescription,
} from '../domain/connection'
import {
  workspaceContextFor,
  workspaceLabel,
  type SessionPendingInteraction,
  type SessionSummary,
} from '../domain/session'
import { DshRpcError, type DshRpcCaller } from './rpc'
import {
  createDshConnection,
  emitDiagnostic,
  emitSlowExchange,
  kLargeMuxFrameCharacters,
  type DiagnosticEvent,
  type DiagnosticListener,
  type DshConnection,
  type DshConnectionOptions,
  type SlowExchangeListener,
} from './transport'
import { SessionPageTurnOutcomeProbe, type TurnOutcomeProbe } from './turn-outcome-probe'
import {
  DSH_MUX_PATH,
  DSH_RPC_ENDPOINTS,
  DSH_STREAM_IDS,
  muxOpenBurst,
} from './wire-endpoints'
import {
  asRecord,
  optionalArray,
  optionalBoolean,
  optionalString,
  requireArray,
  requireBoolean,
  requireNumber,
  requireObject,
  requireString,
  WireDecodeError,
  type JsonRecord,
} from './wire'

/** Deadline for the mux socket to open and the open burst to be sent. */
export const kMuxOpenTimeoutMs = 3000

/** Default hard deadline for the generation's `$events` ready frame. */
export const kMuxReadyTimeoutMs = 30000

/** One workspace row from `workspace/follow`. */
interface WorkspaceRecord {
  readonly workspaceId: string
  readonly path: string
  readonly title: string
  readonly sessionIds: readonly string[]
}

/** Mutable roster row internal to the fold. */
interface SessionRow {
  id: string
  title: string
  workspaceContext: string | null
  workspaceLabel: string | null
  parentSessionId: string | null
  archived: boolean
  blank: boolean
  running: boolean
  completed: boolean
  pendingInteraction: SessionPendingInteraction | null
  updatedAt: number
}

/** One pending forwarded waterfall, keyed by its Host event id. */
interface PendingEvent {
  readonly sessionId: string
  readonly key: string
}

/** Options for {@link MuxSessionClient}. */
export interface MuxSessionClientOptions extends DshConnectionOptions {
  /** Turn-outcome probe override; defaults to one over this connection's RPC. */
  readonly probe?: TurnOutcomeProbe
  /** Deadline for the default turn-outcome probe. */
  readonly probeTimeoutMs?: number
}

/** Receives connection-state publications. */
export type ConnectionStateListener = (state: ConnectionState) => void

/** Receives roster publications. */
export type SessionsListener = (sessions: readonly SessionSummary[]) => void

/**
 * The live session roster and connection lifecycle for one backend.
 *
 * A new client starts connecting immediately; disabling or removing a backend
 * means {@link dispose}. The class is the one lifecycle owner of the
 * generation loop: repeated `start` is idempotent and disposal stops the loop
 * and settles the active generation.
 */
export class MuxSessionClient {
  private readonly connection: DshConnection
  private readonly probe: TurnOutcomeProbe
  private readonly onDiagnostic: DiagnosticListener | undefined
  private readonly onSlowExchange: SlowExchangeListener | undefined
  private readonly now: () => number

  private readonly connectionListeners = new Set<ConnectionStateListener>()
  private readonly sessionListeners = new Set<SessionsListener>()

  private readonly rows = new Map<string, SessionRow>()
  private readonly cwdBySession = new Map<string, string>()
  private readonly workspaceItems = new Map<string, WorkspaceRecord>()
  private readonly workspacePathBySession = new Map<string, string>()
  private readonly archivedSessionIds = new Set<string>()
  private readonly pendingKeysBySession = new Map<string, Map<string, SessionPendingInteraction>>()
  private readonly pendingEventKeys = new Map<string, PendingEvent>()
  private readonly queuedProjections = new Map<string, { title?: string; blank?: boolean }>()

  private sessionsSnapshot: readonly SessionSummary[] = Object.freeze([])
  private connectionSnapshot: ConnectionState = kInitialConnectionState
  private openSessionId: string | null = null
  private dialGeneration = 0
  private remoteEventClientId: string | null = null
  private started = false
  private disposed = false
  private loop: ConnectionLoop | null = null
  private unregisterSource: (() => void) | null = null
  private unsubscribeState: (() => void) | null = null
  private unsubscribeGeneration: (() => void) | null = null
  private refreshInFlight: Promise<void> | null = null

  /**
   * @param options - host, trust, carriers, diagnostics, and probe overrides.
   */
  constructor(options: MuxSessionClientOptions) {
    const { probe, probeTimeoutMs, ...connectionOptions } = options
    this.onDiagnostic = options.onDiagnostic
    this.onSlowExchange = options.onSlowExchange
    this.now = options.now ?? defaultNow
    this.connection = createDshConnection({
      ...connectionOptions,
      recovery: {
        generationReadyTimeoutMs: kMuxReadyTimeoutMs,
        ...options.recovery,
      },
      onDiagnostic: (event) => {
        this.diagnose(event)
      },
      onSlowExchange: (exchange) => {
        emitSlowExchange(this.onSlowExchange, exchange)
      },
    })
    const probeOptions = probeTimeoutMs === undefined ? {} : { timeoutMs: probeTimeoutMs }
    this.probe = probe ?? new SessionPageTurnOutcomeProbe(this.connection.rpc, probeOptions)

    this.unregisterSource = this.connection.handle.registerGenerationSource((signal, ready) =>
      this.runGeneration(signal, ready),
    )
    this.unsubscribeState = this.connection.handle.state.subscribe(() => {
      this.recomputeConnectionState()
    })
    this.unsubscribeGeneration = this.connection.handle.generation.subscribe(() => {
      this.recomputeConnectionState()
    })
    this.started = true
    this.loop = this.connection.handle.start({})
    this.recomputeConnectionState()
    // A subscriber may attach before the socket opens; it must see the
    // pre-attempt state rather than wait for the first transition.
    this.publishSessions()
  }

  /** The current connection state. */
  getConnectionState(): ConnectionState {
    return this.connectionSnapshot
  }

  /** The current roster, ordered newest activity first. */
  getSessions(): readonly SessionSummary[] {
    return this.sessionsSnapshot
  }

  /** The installed unary caller, for the settings/theme and other adapter clients. */
  get rpc(): DshRpcCaller {
    return this.connection.rpc
  }

  /**
   * The forwarded-event generation id once `$events` is ready.
   *
   * A `$events/result` answer binds to this id; the thin shell keeps it so the
   * interaction surface added later can answer without re-reading the frame.
   */
  get forwardedEventClientId(): string | null {
    return this.remoteEventClientId
  }

  /**
   * Observe connection-state changes.
   *
   * @param listener - invoked immediately with the current state, then per change.
   * @returns the disposer removing the listener.
   */
  onConnectionState(listener: ConnectionStateListener): () => void {
    this.connectionListeners.add(listener)
    safeCall(listener, this.connectionSnapshot)
    return () => {
      this.connectionListeners.delete(listener)
    }
  }

  /**
   * Observe roster changes.
   *
   * @param listener - invoked immediately with the current roster, then per change.
   * @returns the disposer removing the listener.
   */
  onSessions(listener: SessionsListener): () => void {
    this.sessionListeners.add(listener)
    safeCall(listener, this.sessionsSnapshot)
    return () => {
      this.sessionListeners.delete(listener)
    }
  }

  /**
   * Roster subscription alias for the notification fold's snapshot-source seam.
   *
   * @param listener - receives the current roster immediately, then per change.
   * @returns the disposer removing the listener.
   */
  subscribe(listener: SessionsListener): () => void {
    return this.onSessions(listener)
  }

  /**
   * Pull `session/list` and replace the roster with the Host's answer.
   *
   * Called on foreground resume and after a replayed generation; concurrent
   * calls share one in-flight read.
   */
  refreshSessions(): Promise<void> {
    const inFlight = this.refreshInFlight
    if (inFlight !== null) return inFlight
    const refresh = this.loadSessions()
    this.refreshInFlight = refresh
    return refresh.finally(() => {
      if (this.refreshInFlight === refresh) this.refreshInFlight = null
    })
  }

  /** Re-dial now instead of waiting out the backoff. */
  reconnectNow(): void {
    if (this.disposed) return
    this.connection.handle.reconnect()
  }

  /**
   * Record the session the user is viewing.
   *
   * Opening a session consumes its finished-but-unviewed reminder, and a turn
   * that finishes while its session is open arms nothing. The thin adapter
   * keeps no transcript window per session, so this is the whole open effect.
   *
   * @param sessionId - the viewed session, or null when no session is open.
   */
  openSession(sessionId: string | null): void {
    this.openSessionId = sessionId
    if (sessionId === null) return
    const row = this.rows.get(sessionId)
    if (row !== undefined && row.completed) {
      row.completed = false
      this.publishSessions()
    }
  }

  /** The turn-outcome probe bound to this backend. */
  turnProbe(): TurnOutcomeProbe {
    return this.probe
  }

  /**
   * Read one completed session's terminal turn facts.
   *
   * @param sessionId - the session whose turn just ended.
   * @returns the facts, or null when the probe could not read them.
   */
  probeTurnOutcome(sessionId: string) {
    return this.probe.probe(sessionId)
  }

  /** Stop the generation loop, settle the socket, and clear observers. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.started = false
    this.loop?.stop()
    this.loop = null
    this.unregisterSource?.()
    this.unregisterSource = null
    this.unsubscribeState?.()
    this.unsubscribeState = null
    this.unsubscribeGeneration?.()
    this.unsubscribeGeneration = null
    this.publishConnectionState(kInitialConnectionState)
    this.rows.clear()
    this.sessionsSnapshot = Object.freeze([])
    for (const listener of this.sessionListeners) safeCall(listener, this.sessionsSnapshot)
    this.connectionListeners.clear()
    this.sessionListeners.clear()
  }

  // ---------------------------------------------------------------------
  // Generation source
  // ---------------------------------------------------------------------

  /**
   * One generation: open the mux socket, register the three streams, and stay
   * pending until the socket is lost or the controller aborts the generation.
   *
   * @param signal - the generation's cancellation.
   * @param ready - one-shot readiness report carrying the Host `home`.
   * @returns a promise settling only when this generation ends.
   */
  private runGeneration(
    signal: AbortSignal,
    ready: (host: ConnectionHostInfo) => void,
  ): Promise<void> {
    this.dialGeneration += 1
    this.recomputeConnectionState()
    const socket = this.connection.openMuxSocket()
    return new Promise<void>((resolve, reject) => {
      let settled = false
      let opened = false
      let readyReported = false
      const timers: ReturnType<typeof setTimeout>[] = []

      const cleanup = (): void => {
        for (const timer of timers) clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        socket.removeEventListener('open', onOpen)
        socket.removeEventListener('message', onMessage)
        socket.removeEventListener('error', onError)
        socket.removeEventListener('close', onClose)
        try {
          socket.close(1000, 'generation ended')
        } catch {
          // A socket already closed by the transport is not a failure here.
        }
      }

      const settle = (error?: unknown): void => {
        if (settled) return
        settled = true
        cleanup()
        if (error === undefined) {
          resolve()
        } else {
          this.diagnose({
            level: 'error',
            context: 'mux.generation',
            message: 'connection generation failed',
            error,
          })
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      }

      const onAbort = (): void => {
        settle()
      }

      const onOpen = (): void => {
        opened = true
        try {
          for (const message of muxOpenBurst()) socket.send(JSON.stringify(message))
        } catch (error) {
          settle(error)
        }
      }

      const onError = (): void => {
        settle(new Error('dsh mux: socket error before the generation ended'))
      }

      const onClose = (): void => {
        settle(new Error('dsh mux: socket closed before the generation ended'))
      }

      const onMessage = (event: { readonly data: unknown }): void => {
        if (typeof event.data !== 'string') {
          settle(new Error('dsh mux: server frame is not a text message'))
          return
        }
        const text = event.data
        if (text.length >= kLargeMuxFrameCharacters) {
          emitSlowExchange(this.onSlowExchange, {
            kind: 'mux',
            route: DSH_MUX_PATH,
            bytes: text.length,
            elapsedMs: 0,
          })
        }
        let frame: RemoteStreamServerMessage
        const started = this.now()
        try {
          frame = parseRemoteStreamServerMessage(text)
        } catch (error) {
          settle(new Error(`dsh mux: invalid server frame (${describeError(error)})`))
          return
        }
        try {
          this.applyMuxFrame(
            frame,
            (host) => {
              if (readyReported) {
                this.diagnose({
                  level: 'warning',
                  context: 'mux.ready',
                  message: 'duplicate remote-events ready frame ignored',
                })
                return
              }
              readyReported = true
              ready(host)
            },
            this.now() - started,
          )
        } catch (error) {
          settle(error)
        }
      }

      if (signal.aborted) {
        settle()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      socket.addEventListener('open', onOpen)
      socket.addEventListener('message', onMessage)
      socket.addEventListener('error', onError)
      socket.addEventListener('close', onClose)
      timers.push(
        setTimeout(() => {
          if (!opened) settle(new Error(`dsh mux: socket did not open within ${kMuxOpenTimeoutMs}ms`))
        }, kMuxOpenTimeoutMs),
      )
    })
  }

  /**
   * Route one mux server frame to its logical stream.
   *
   * @param frame - the validated server frame.
   * @param reportReady - one-shot readiness report.
   * @param elapsedMs - parse time, for the slow-frame trail.
   */
  private applyMuxFrame(
    frame: RemoteStreamServerMessage,
    reportReady: (host: ConnectionHostInfo) => void,
    elapsedMs: number,
  ): void {
    switch (frame.type) {
      case 'item':
        switch (frame.streamId) {
          case DSH_STREAM_IDS.workspaceFollow:
            this.applyWorkspaceFrame(frame.value)
            return
          case DSH_STREAM_IDS.sessionControl:
            this.applyControlFrame(frame.value)
            return
          case DSH_STREAM_IDS.events:
            this.applyRemoteEventsFrame(frame.value, reportReady)
            return
          default:
            this.diagnose({
              level: 'debug',
              context: 'mux.stream',
              message: 'frame for an unregistered stream id ignored',
              metadata: { streamId: frame.streamId, elapsedMs },
            })
            return
        }
      case 'error':
        throw new Error(
          `dsh mux: stream "${frame.streamId}" failed (${frame.error.code}: ${frame.error.message})`,
        )
      case 'end':
        throw new Error(`dsh mux: stream "${frame.streamId}" ended`)
      default:
        throw new Error('dsh mux: unknown server frame type')
    }
  }

  // ---------------------------------------------------------------------
  // workspace/follow
  // ---------------------------------------------------------------------

  /**
   * Fold one `workspace/follow` frame.
   *
   * @param value - the frame value.
   */
  private applyWorkspaceFrame(value: unknown): void {
    const frame = requireObject(value, 'workspace/follow frame')
    const type = requireString(frame, 'type', 'workspace/follow frame type')
    switch (type) {
      case 'baseline':
      case 'replace': {
        const listing = requireObject(frame.value, 'workspace/follow value')
        const items = requireArray(listing, 'items', 'workspace/follow value.items')
        const next = new Map<string, WorkspaceRecord>()
        for (let index = 0; index < items.length; index++) {
          const workspace = decodeWorkspace(items[index], `workspace/follow value.items[${index}]`)
          next.set(workspace.workspaceId, workspace)
        }
        this.workspaceItems.clear()
        for (const [workspaceId, workspace] of next) this.workspaceItems.set(workspaceId, workspace)
        this.replaceArchived(stringList(listing, 'archivedSessionIds', 'workspace/follow value'))
        this.rebuildWorkspacePaths()
        this.applyRosterWorkspaceFacts()
        this.publishSessions()
        return
      }
      case 'upsert': {
        const workspace = decodeWorkspace(frame.workspace, 'workspace/follow workspace')
        this.workspaceItems.set(workspace.workspaceId, workspace)
        this.rebuildWorkspacePaths()
        this.applyRosterWorkspaceFacts()
        this.publishSessions()
        return
      }
      case 'remove': {
        const workspaceId = requireString(frame, 'workspaceId')
        if (this.workspaceItems.delete(workspaceId)) {
          this.rebuildWorkspacePaths()
          this.applyRosterWorkspaceFacts()
          this.publishSessions()
        }
        return
      }
      case 'archived':
        this.replaceArchived(stringList(frame, 'archivedSessionIds', 'workspace/follow frame'))
        this.applyRosterWorkspaceFacts()
        this.publishSessions()
        return
      case 'pinned':
      case 'order':
        // The shell's roster carries neither pins nor Workspace ordering; both
        // are acknowledged here so a new host frame is a deliberate no-op.
        this.diagnose({
          level: 'debug',
          context: 'mux.workspace',
          message: `workspace/follow ${type} frame has no roster consumer`,
        })
        return
      default:
        throw new WireDecodeError('workspace/follow frame type', `has unexpected value "${type}"`)
    }
  }

  /**
   * Replace the registry-global archive set.
   *
   * @param ids - the complete archived session id set.
   */
  private replaceArchived(ids: readonly string[]): void {
    this.archivedSessionIds.clear()
    for (const id of ids) this.archivedSessionIds.add(id)
  }

  /** Rebuild the session-to-workspace-path membership from the workspace rows. */
  private rebuildWorkspacePaths(): void {
    this.workspacePathBySession.clear()
    for (const workspace of this.workspaceItems.values()) {
      for (const sessionId of workspace.sessionIds) {
        this.workspacePathBySession.set(sessionId, workspace.path)
      }
    }
  }

  /** Re-stamp every roster row's archive and workspace facts. */
  private applyRosterWorkspaceFacts(): void {
    for (const row of this.rows.values()) this.applyRowWorkspaceFacts(row)
  }

  /**
   * Recompute one row's archived flag, workspace label and disambiguator.
   *
   * @param row - the row to update.
   */
  private applyRowWorkspaceFacts(row: SessionRow): void {
    row.archived = this.archivedSessionIds.has(row.id)
    const path = this.workspacePathBySession.get(row.id) ?? this.cwdBySession.get(row.id) ?? null
    row.workspaceLabel = workspaceLabel(path)
    row.workspaceContext = workspaceContextFor(row.title, path)
  }

  // ---------------------------------------------------------------------
  // session/control
  // ---------------------------------------------------------------------

  /**
   * Fold one `session/control` frame.
   *
   * @param value - the frame value.
   */
  private applyControlFrame(value: unknown): void {
    const frame = requireObject(value, 'session/control frame')
    const type = requireString(frame, 'type', 'session/control frame type')
    if (type === 'baseline') {
      const baseline = requireObject(frame.value, 'session/control value')
      const projections = asRecord(baseline.projections)
      if (projections !== null) {
        for (const [sessionId, rawBlock] of Object.entries(projections)) {
          const block = requireObject(rawBlock, `session/control projections.${sessionId}`)
          const values = asRecord(block.values) ?? {}
          this.applyControlValues(sessionId, values, true)
        }
      }
      this.publishSessions()
      return
    }
    if (type === 'projection' || type === 'session/projection') {
      const sessionId = requireString(frame, 'sessionId')
      const changes = optionalArray(frame, 'changes')
      if (changes.length > 0 || Array.isArray(frame.changes)) {
        for (let index = 0; index < changes.length; index++) {
          const change = requireObject(changes[index], `session/control changes[${index}]`)
          const key = requireString(change, 'key', `session/control changes[${index}].key`)
          this.applyControlValue(sessionId, key, change.val)
        }
      } else {
        // 0.2.0 carried one top-level key/value pair; keep reading it so a host
        // on either side of the 0.2.2 `changes` cut still folds.
        const key = requireString(frame, 'key', 'session/control projection key')
        this.applyControlValue(sessionId, key, frame.value)
      }
      this.publishSessions()
      return
    }
    throw new WireDecodeError('session/control frame type', `has unexpected value "${type}"`)
  }

  /**
   * Apply one complete projection value block.
   *
   * The baseline is authoritative for the keys this shell renders: a title the
   * baseline omits clears rather than keeping a value from an earlier
   * generation.
   *
   * @param sessionId - the addressed session.
   * @param values - the block's projection values.
   * @param complete - whether the block is the Host's whole store for the session.
   */
  private applyControlValues(sessionId: string, values: JsonRecord, complete: boolean): void {
    const row = this.rows.get(sessionId)
    const queued = this.queuedProjections.get(sessionId) ?? {}
    if (Object.hasOwn(values, 'title')) {
      const raw = values.title
      queued.title = typeof raw === 'string' ? raw : ''
    } else if (complete && row !== undefined) {
      queued.title = ''
    }
    if (Object.hasOwn(values, 'sessionListMetadata')) {
      const metadata = asRecord(values.sessionListMetadata)
      const blank = metadata === null ? null : optionalBoolean(metadata, 'blank')
      if (blank !== null) queued.blank = blank
    }
    if (queued.title !== undefined || queued.blank !== undefined) {
      this.queuedProjections.set(sessionId, queued)
    }
    if (row !== undefined) {
      if (queued.title !== undefined) row.title = queued.title
      if (queued.blank !== undefined) row.blank = queued.blank
      this.applyRowWorkspaceFacts(row)
    }
  }

  /**
   * Apply one live projection change.
   *
   * @param sessionId - the addressed session.
   * @param key - projection key.
   * @param value - the key's new value.
   */
  private applyControlValue(sessionId: string, key: string, value: unknown): void {
    switch (key) {
      case 'title': {
        const title = typeof value === 'string' ? value : ''
        const queued = this.queuedProjections.get(sessionId) ?? {}
        queued.title = title
        this.queuedProjections.set(sessionId, queued)
        const row = this.rows.get(sessionId)
        if (row !== undefined) {
          row.title = title
          this.applyRowWorkspaceFacts(row)
        }
        return
      }
      case 'sessionListMetadata': {
        const metadata = asRecord(value)
        const blank = metadata === null ? null : optionalBoolean(metadata, 'blank')
        if (blank === null) return
        const queued = this.queuedProjections.get(sessionId) ?? {}
        queued.blank = blank
        this.queuedProjections.set(sessionId, queued)
        const row = this.rows.get(sessionId)
        if (row !== undefined) row.blank = blank
        return
      }
      default:
        this.diagnose({
          level: 'debug',
          context: 'mux.projection',
          message: 'projection key has no roster consumer',
          metadata: { key, sessionId },
        })
    }
  }

  // ---------------------------------------------------------------------
  // $events
  // ---------------------------------------------------------------------

  /**
   * Fold one `$events` downlink frame.
   *
   * @param value - the frame value.
   * @param reportReady - the generation's one-shot readiness report.
   */
  private applyRemoteEventsFrame(
    value: unknown,
    reportReady: (host: ConnectionHostInfo) => void,
  ): void {
    const frame = requireObject(value, 'remote-events frame')
    const type = requireString(frame, 'type', 'remote-events frame type')
    switch (type) {
      case 'ready': {
        const host = requireObject(frame.host, 'remote-events ready host')
        const home = host.home
        if (typeof home !== 'string' || home.trim() === '') {
          throw new WireDecodeError('remote-events ready host.home', 'is missing or empty')
        }
        this.remoteEventClientId = optionalString(frame, 'clientId')
        // A new generation re-delivers every still-pending waterfall after this
        // frame, so the previous generation's cards are dropped first.
        this.resetPendingInteractions()
        reportReady({ home })
        return
      }
      case 'emit': {
        const event = requireString(frame, 'event', 'remote-events emit event')
        const args = requireArray(frame, 'args', 'remote-events emit args')
        this.applyForwardedEvent(event, args)
        return
      }
      case 'waterfall':
        this.deliverWaterfall(frame)
        return
      case 'cancel': {
        const eventId = requireString(frame, 'eventId', 'remote-events cancel eventId')
        this.settlePendingEvent(eventId)
        return
      }
      default:
        this.diagnose({
          level: 'debug',
          context: 'mux.events',
          message: 'remote-events frame type has no fold',
          metadata: { type },
        })
    }
  }

  /**
   * Fold one forwarded Host event (`{type: 'emit', event, args}`).
   *
   * Every name the shell consumes is enumerated; the reference allowlist's
   * other names are acknowledged at debug level rather than silently dropped.
   *
   * @param event - forwarded Host event name.
   * @param args - positional Host arguments.
   */
  private applyForwardedEvent(event: string, args: readonly unknown[]): void {
    switch (event) {
      case 'api-session/status': {
        const sessionId = args[0]
        const running = args[1]
        if (typeof sessionId !== 'string' || typeof running !== 'boolean') {
          this.malformedForwarded('api-session/status')
          return
        }
        this.foldSessionRunning(sessionId, running)
        return
      }
      case 'api-session/added': {
        const summary = asRecord(args[0])
        if (summary === null) {
          this.malformedForwarded('api-session/added')
          return
        }
        this.applySessionAdded(summary)
        return
      }
      case 'api-session/removed': {
        const sessionId = args[0]
        if (typeof sessionId !== 'string') {
          this.malformedForwarded('api-session/removed')
          return
        }
        this.applySessionRemoved(sessionId)
        return
      }
      case 'api-session/activity': {
        const sessionId = args[0]
        const updatedAt = args[1]
        if (typeof sessionId !== 'string' || typeof updatedAt !== 'number') {
          this.malformedForwarded('api-session/activity')
          return
        }
        const row = this.rows.get(sessionId)
        if (row === undefined) return
        row.updatedAt = updatedAt
        this.publishSessions()
        return
      }
      case 'api-session/error': {
        const sessionId = args[0]
        const message = args[1]
        if (typeof sessionId !== 'string' || typeof message !== 'string') {
          this.malformedForwarded('api-session/error')
          return
        }
        // The roster row carries no Agent-failure field: a failure with no turn
        // position is surfaced in the operation trail, not invented into state.
        this.diagnose({
          level: 'warning',
          context: 'mux.session-error',
          message: 'session Agent reported a failure outside a turn',
          metadata: { sessionId, agentMessage: message },
        })
        return
      }
      case 'settings/document-updated':
        this.diagnose({
          level: 'debug',
          context: 'mux.forwarded',
          message: 'settings document changed; settings surfaces re-read on demand',
        })
        return
      default:
        this.diagnose({
          level: 'debug',
          context: 'mux.forwarded',
          message: 'forwarded Host event has no roster consumer',
          metadata: { event },
        })
    }
  }

  /**
   * Fold one `api-session/added` summary.
   *
   * @param summary - the wire summary object.
   */
  private applySessionAdded(summary: JsonRecord): void {
    const row = decodeSessionSummary(summary, 'remote.event:api-session/added')
    const existing = this.rows.get(row.id)
    row.completed = row.running ? false : (existing?.completed ?? false)
    this.rows.set(row.id, row)
    this.applyRowWorkspaceFacts(row)
    this.applyQueuedProjection(row)
    this.refreshPending(row)
    this.publishSessions()
  }

  /**
   * Fold one `api-session/removed` id.
   *
   * A subagent child keeps its roster row — the catalog still navigates its
   * history after its Agent ends — so it only stops running.
   *
   * @param sessionId - the removed session id.
   */
  private applySessionRemoved(sessionId: string): void {
    const row = this.rows.get(sessionId)
    if (row === undefined) return
    if (row.parentSessionId !== null) {
      row.running = false
      this.publishSessions()
      return
    }
    this.rows.delete(sessionId)
    this.pendingKeysBySession.delete(sessionId)
    this.queuedProjections.delete(sessionId)
    this.cwdBySession.delete(sessionId)
    for (const [eventId, pending] of this.pendingEventKeys) {
      if (pending.sessionId === sessionId) this.pendingEventKeys.delete(eventId)
    }
    this.publishSessions()
  }

  /**
   * Fold one running bit and its completion edge.
   *
   * A true→false edge arms `completed` only when the session is not the one
   * being viewed; running again clears the reminder. The first observation of a
   * session seeds the running bit without arming.
   *
   * @param sessionId - the session.
   * @param running - whether a turn is executing.
   */
  private foldSessionRunning(sessionId: string, running: boolean): void {
    const row = this.rows.get(sessionId)
    if (row === undefined) return
    const wasRunning = row.running
    row.running = running
    row.blank = row.blank && !running
    if (running) {
      row.completed = false
    } else if (wasRunning) {
      row.completed = sessionId !== this.openSessionId
    }
    this.publishSessions()
  }

  /**
   * Apply a projection value block cached before its roster row arrived.
   *
   * @param row - the newly inserted row.
   */
  private applyQueuedProjection(row: SessionRow): void {
    const queued = this.queuedProjections.get(row.id)
    if (queued === undefined) return
    if (queued.title !== undefined) row.title = queued.title
    if (queued.blank !== undefined) row.blank = queued.blank
    this.applyRowWorkspaceFacts(row)
  }

  // ---------------------------------------------------------------------
  // Pending interactive waterfalls
  // ---------------------------------------------------------------------

  /**
   * Fold one pending interactive waterfall into the roster's amber status.
   *
   * @param frame - the waterfall frame.
   */
  private deliverWaterfall(frame: JsonRecord): void {
    const event = requireString(frame, 'event', 'remote-events waterfall event')
    const eventId = requireString(frame, 'eventId', 'remote-events waterfall eventId')
    const sessionId = requireString(frame, 'agentId', 'remote-events waterfall agentId')
    const request = requireObject(frame.request, 'remote-events waterfall request')
    let kind: SessionPendingInteraction
    let key: string
    switch (event) {
      case 'approval/request':
        kind = 'approval'
        key = `a:${eventId}`
        break
      case 'user-questions/request':
        kind = isPlanReviewRequest(request.questions) ? 'planReview' : 'question'
        key = `q:${eventId}`
        break
      default:
        // A waterfall this client does not answer; the Host's own chain must
        // receive `next`, which this thin shell has no surface to decide.
        this.diagnose({
          level: 'debug',
          context: 'mux.events',
          message: 'forwarded waterfall has no shell answerer',
          metadata: { event, eventId },
        })
        return
    }
    const keys = this.pendingKeysBySession.get(sessionId) ?? new Map<string, SessionPendingInteraction>()
    keys.set(key, kind)
    this.pendingKeysBySession.set(sessionId, keys)
    this.pendingEventKeys.set(eventId, { sessionId, key })
    const row = this.rows.get(sessionId)
    if (row !== undefined) this.refreshPending(row)
    this.publishSessions()
  }

  /**
   * Drop one pending waterfall by its Host event id.
   *
   * @param eventId - the cancelled/settled event id.
   */
  private settlePendingEvent(eventId: string): void {
    const pending = this.pendingEventKeys.get(eventId)
    if (pending === undefined) return
    this.pendingEventKeys.delete(eventId)
    const keys = this.pendingKeysBySession.get(pending.sessionId)
    keys?.delete(pending.key)
    if (keys !== undefined && keys.size === 0) this.pendingKeysBySession.delete(pending.sessionId)
    const row = this.rows.get(pending.sessionId)
    if (row !== undefined) this.refreshPending(row)
    this.publishSessions()
  }

  /** Drop every pending waterfall at a generation boundary. */
  private resetPendingInteractions(): void {
    this.pendingEventKeys.clear()
    this.pendingKeysBySession.clear()
    let changed = false
    for (const row of this.rows.values()) {
      if (row.pendingInteraction === null) continue
      row.pendingInteraction = null
      changed = true
    }
    if (changed) this.publishSessions()
  }

  /**
   * Re-derive one row's pending interaction.
   *
   * A non-approval interaction (question or plan review) outranks an approval,
   * matching the Web client's list-status projection.
   *
   * @param row - the row to update.
   */
  private refreshPending(row: SessionRow): void {
    const keys = this.pendingKeysBySession.get(row.id)
    if (keys === undefined || keys.size === 0) {
      row.pendingInteraction = null
      return
    }
    let first: SessionPendingInteraction | null = null
    for (const kind of keys.values()) {
      if (kind !== 'approval') {
        row.pendingInteraction = kind
        return
      }
      if (first === null) first = kind
    }
    row.pendingInteraction = first
  }

  // ---------------------------------------------------------------------
  // Roster pull
  // ---------------------------------------------------------------------

  /** Pull `session/list` and replace the roster. */
  private async loadSessions(): Promise<void> {
    const result = await this.connection.rpc<unknown>(DSH_RPC_ENDPOINTS.sessionList, {})
    if (!result.ok) throw new DshRpcError(result.error)
    const value = requireObject(result.value, 'session/list value')
    const items = requireArray(value, 'items', 'session/list value.items')
    const next = new Map<string, SessionRow>()
    const nextCwd = new Map<string, string>()
    for (let index = 0; index < items.length; index++) {
      const item = requireObject(items[index], `session/list value.items[${index}]`)
      const row = decodeSessionSummary(item, `session/list value.items[${index}]`)
      const held = this.rows.get(row.id)
      row.completed = row.running
        ? false
        : (held?.completed ?? false) || (held?.running === true && row.id !== this.openSessionId)
      const cwd = optionalString(item, 'cwd')
      if (cwd !== null) nextCwd.set(row.id, cwd)
      next.set(row.id, row)
    }
    this.rows.clear()
    for (const [id, row] of next) this.rows.set(id, row)
    this.cwdBySession.clear()
    for (const [id, cwd] of nextCwd) this.cwdBySession.set(id, cwd)

    for (const [id, row] of this.rows) {
      this.applyRowWorkspaceFacts(row)
      this.refreshPending(row)
      // The pull's own projection block is authoritative for a listed row, so
      // a value cached from an earlier control frame must not overwrite it.
      this.queuedProjections.delete(id)
    }
    for (const id of this.pendingKeysBySession.keys()) {
      if (!this.rows.has(id)) this.pendingKeysBySession.delete(id)
    }
    for (const [eventId, pending] of this.pendingEventKeys) {
      if (!this.rows.has(pending.sessionId)) this.pendingEventKeys.delete(eventId)
    }
    for (const id of this.queuedProjections.keys()) {
      if (!this.rows.has(id)) this.queuedProjections.delete(id)
    }
    this.publishSessions()
  }

  // ---------------------------------------------------------------------
  // Publication and diagnostics
  // ---------------------------------------------------------------------

  /** Recompute the published connection state from the upstream sources. */
  private recomputeConnectionState(): void {
    if (this.disposed) return
    const upstream = this.connection.handle.state.getSnapshot()
    const generation = this.connection.handle.generation.getSnapshot()
    let phase: ConnectionPhase
    if (generation !== undefined) {
      phase = 'connected'
    } else if (!this.started) {
      phase = 'disconnected'
    } else if (upstream === 'disconnected') {
      phase = 'reconnecting'
    } else {
      phase = 'connecting'
    }
    const hostDescription: HostDescription | null =
      generation === undefined ? null : { home: generation.host.home }
    this.publishConnectionState({
      phase,
      hostDescription,
      generation: this.dialGeneration,
    })
  }

  /**
   * Publish one connection state when it differs from the current one.
   *
   * @param next - the new state.
   */
  private publishConnectionState(next: ConnectionState): void {
    const current = this.connectionSnapshot
    if (
      current.phase === next.phase &&
      current.generation === next.generation &&
      current.hostDescription?.home === next.hostDescription?.home
    ) {
      return
    }
    this.connectionSnapshot = Object.freeze(next)
    for (const listener of this.connectionListeners) safeCall(listener, this.connectionSnapshot)
  }

  /** Publish a fresh immutable roster snapshot. */
  private publishSessions(): void {
    if (this.disposed) return
    const list = [...this.rows.values()]
      .sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id))
      .map((row) => freezeSummary(row))
    this.sessionsSnapshot = Object.freeze(list)
    for (const listener of this.sessionListeners) safeCall(listener, this.sessionsSnapshot)
  }

  /**
   * Emit one diagnostic through the configured sink.
   *
   * @param event - the diagnostic.
   */
  private diagnose(event: DiagnosticEvent): void {
    emitDiagnostic(this.onDiagnostic, event)
  }

  /**
   * Report one unreadable forwarded event without tearing down the generation.
   *
   * @param event - the forwarded event name.
   */
  private malformedForwarded(event: string): void {
    this.diagnose({
      level: 'warning',
      context: 'mux.forwarded',
      message: 'forwarded Host event has malformed positional args',
      metadata: { event },
    })
  }
}

/**
 * Freeze one internal row into the domain roster shape.
 *
 * @param row - the mutable row.
 * @returns the immutable published row.
 */
function freezeSummary(row: SessionRow): SessionSummary {
  return Object.freeze({
    id: row.id,
    title: row.title,
    workspaceContext: row.workspaceContext,
    parentSessionId: row.parentSessionId,
    archived: row.archived,
    blank: row.blank,
    running: row.running,
    completed: row.completed,
    pendingInteraction: row.pendingInteraction,
    updatedAt: row.updatedAt,
    workspaceLabel: row.workspaceLabel,
  })
}

/**
 * Decode one `session/list` row or `api-session/added` summary.
 *
 * @param summary - the wire object.
 * @param context - field-path prefix for a decode failure.
 * @returns the roster row.
 * @throws {WireDecodeError} naming the missing field.
 */
function decodeSessionSummary(summary: JsonRecord, context: string): SessionRow {
  const id = requireString(summary, 'sessionId', `${context}.sessionId`)
  const updatedAt = requireNumber(summary, 'updatedAt', `${context}.updatedAt`)
  const running = requireBoolean(summary, 'running', `${context}.running`)
  const projections = asRecord(summary.projections)
  const values = projections === null ? null : asRecord(projections.values)
  const metadata = values === null ? null : asRecord(values.sessionListMetadata)
  const metadataBlank = metadata === null ? null : optionalBoolean(metadata, 'blank')
  const blank = optionalBoolean(summary, 'blank') ?? metadataBlank ?? true
  const rawTitle = values === null ? null : values.title
  const title = typeof rawTitle === 'string' ? rawTitle : ''
  return {
    id,
    title,
    workspaceContext: null,
    workspaceLabel: null,
    parentSessionId: optionalString(summary, 'parentSessionId'),
    archived: false,
    blank,
    running,
    completed: false,
    pendingInteraction: null,
    updatedAt,
  }
}

/**
 * Decode one Workspace row from `workspace/follow`.
 *
 * @param value - the wire value.
 * @param context - field-path prefix.
 * @returns the workspace record.
 * @throws {WireDecodeError} naming the missing field.
 */
function decodeWorkspace(value: unknown, context: string): WorkspaceRecord {
  const workspace = requireObject(value, context)
  const sessionIds = requireArray(workspace, 'sessionIds', `${context}.sessionIds`)
  const ids: string[] = []
  for (let index = 0; index < sessionIds.length; index++) {
    const entry = sessionIds[index]
    if (typeof entry !== 'string' || entry === '') {
      throw new WireDecodeError(`${context}.sessionIds[${index}]`, 'is not a non-empty string')
    }
    ids.push(entry)
  }
  return {
    workspaceId: requireString(workspace, 'workspaceId', `${context}.workspaceId`),
    path: requireString(workspace, 'path', `${context}.path`),
    title: requireString(workspace, 'title', `${context}.title`),
    sessionIds: ids,
  }
}

/**
 * Read one required string array.
 *
 * @param record - the containing object.
 * @param field - field name.
 * @param context - field-path prefix.
 * @returns the strings.
 */
function stringList(record: JsonRecord, field: string, context: string): readonly string[] {
  const raw = requireArray(record, field, `${context}.${field}`)
  const values: string[] = []
  for (let index = 0; index < raw.length; index++) {
    const entry = raw[index]
    if (typeof entry !== 'string' || entry === '') {
      throw new WireDecodeError(`${context}.${field}[${index}]`, 'is not a non-empty string')
    }
    values.push(entry)
  }
  return values
}

/**
 * Whether one question batch is the plan-review presentation case.
 *
 * Port of the Web client's `planReviewOf`: exactly one question carrying the
 * plan as `detail`, the `plan-review` intent, at most two options, no
 * multi-select, and the named approve option present.
 *
 * @param rawQuestions - the waterfall request's `questions` value.
 * @returns true only for the plan-review shape.
 */
function isPlanReviewRequest(rawQuestions: unknown): boolean {
  if (!Array.isArray(rawQuestions) || rawQuestions.length !== 1) return false
  const question = asRecord(rawQuestions[0])
  if (question === null) return false
  const intent = asRecord(question.intent)
  if (intent === null || intent.kind !== 'plan-review' || question.detail === undefined) return false
  if (question.multiSelect === true) return false
  const options = Array.isArray(question.options) ? question.options : []
  if (options.length > 2) return false
  const approve = intent.approve
  if (typeof approve !== 'string') return false
  return options.some((option) => asRecord(option)?.label === approve)
}

/** The default monotone clock. */
function defaultNow(): number {
  return typeof globalThis.performance?.now === 'function'
    ? globalThis.performance.now()
    : Date.now()
}

/**
 * Invoke one listener with isolation: a surface must not break the fold.
 *
 * @param listener - the listener.
 * @param value - its argument.
 */
function safeCall<T>(listener: (value: T) => void, value: T): void {
  try {
    listener(value)
  } catch {
    // Publication continues for the remaining listeners.
  }
}

/**
 * Render one thrown value for a diagnostic message.
 *
 * @param error - the thrown value.
 * @returns a short message.
 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
