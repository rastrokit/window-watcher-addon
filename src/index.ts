import {
  type AddonContext,
  type AddonExecuteOperationalActionRequest,
  type AddonOperationalItem,
  type AddonOperationalListRequest,
  type AddonOperationalListResponse,
  type AddonSettingsValues,
  type AddonVaultScope,
  AppError,
  type CoreConnectionScope,
  Either,
  type IAddon,
} from '@rastrokit/sdk'

import {
  isAppIgnored,
  matchWindowRule,
  parseIgnoredAppsCsv,
  type TaskDestinationSetting,
  type WindowRuleSetting,
} from './rules'
import {
  type CapturedWindowSession,
  WindowSessionStore,
} from './session-store'
import {
  type CompletedWindowBlock,
  WindowSessionTracker,
} from './session-tracker'
import { createWindowWatcherSettingsSchema } from './settings-schema'
import {
  type IActiveWindowReader,
  OsActiveWindowReader,
} from './window-reader'

interface WatcherSettings {
  readonly enabled: boolean
  readonly minBlockMinutes: number
  readonly mergeGapSeconds: number
  readonly ignoredApps: readonly string[]
  readonly defaultDestination: TaskDestinationSetting | null
  readonly rules: readonly WindowRuleSetting[]
}

const DEFAULT_SETTINGS: WatcherSettings = {
  enabled: true,
  minBlockMinutes: 5,
  mergeGapSeconds: 90,
  ignoredApps: ['whatsapp', 'spotify', '1password', 'bitwarden'],
  defaultDestination: null,
  rules: [],
}

const ACTIVE_NOW_ITEM_ID = 'active-window-now'

function isPlainRecord(
  value: object | string | number | boolean | null | undefined,
): value is Record<string, object | string | number | boolean | null> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseDestination(
  raw: object | string | number | boolean | null | undefined,
): TaskDestinationSetting | null {
  if (!isPlainRecord(raw)) return null

  const workspaceId = raw['workspaceId']
  const connectionInstanceId = raw['connectionInstanceId']
  const taskId = raw['taskId']
  const activityId = raw['activityId']

  if (
    typeof workspaceId !== 'string' ||
    typeof connectionInstanceId !== 'string' ||
    typeof taskId !== 'string'
  ) {
    return null
  }

  if (typeof activityId === 'string' && activityId.length > 0) {
    return { workspaceId, connectionInstanceId, taskId, activityId }
  }

  return { workspaceId, connectionInstanceId, taskId }
}

function parseRules(
  raw: object | string | number | boolean | null | undefined,
): readonly WindowRuleSetting[] {
  if (!Array.isArray(raw)) return []

  const parsed: WindowRuleSetting[] = []
  for (const item of raw) {
    if (!isPlainRecord(item)) continue
    const name = item['name']
    const enabled = item['enabled']
    const destination = parseDestination(item['destination'])
    if (typeof name !== 'string' || destination === null) continue

    const appPattern =
      typeof item['appPattern'] === 'string' ? item['appPattern'] : undefined
    const titlePattern =
      typeof item['titlePattern'] === 'string'
        ? item['titlePattern']
        : undefined

    parsed.push({
      name,
      enabled: enabled !== false,
      appPattern,
      titlePattern,
      destination,
    })
  }
  return parsed
}

function parseSettings(values: AddonSettingsValues): WatcherSettings {
  const enabled = values['enabled'] !== false
  const rawMin = values['minBlockMinutes']
  const minBlockMinutes =
    typeof rawMin === 'number' && rawMin >= 1 ? rawMin : 5
  const rawGap = values['mergeGapSeconds']
  const mergeGapSeconds =
    typeof rawGap === 'number' && rawGap >= 10 ? rawGap : 90
  const rawIgnored = values['ignoredApps']
  const ignoredApps =
    typeof rawIgnored === 'string'
      ? parseIgnoredAppsCsv(rawIgnored)
      : DEFAULT_SETTINGS.ignoredApps

  return {
    enabled,
    minBlockMinutes,
    mergeGapSeconds,
    ignoredApps,
    defaultDestination: parseDestination(values['defaultDestination']),
    rules: parseRules(values['rules']),
  }
}

function formatDurationLabel(seconds: number): string {
  const mins = Math.floor(seconds / 60)
  const rem = seconds % 60
  if (mins === 0) return `${rem}s`
  if (rem === 0) return `${mins} min`
  return `${mins} min ${rem}s`
}

export class WindowWatcherAddon implements IAddon {
  private context: AddonContext | null = null
  private pollTimer: NodeJS.Timeout | null = null
  private activeWorkspaceId: string | null = null
  private settings: WatcherSettings = DEFAULT_SETTINGS
  private readonly cleanups: (() => void)[] = []
  private readonly store = new WindowSessionStore()
  private readonly tracker = new WindowSessionTracker({
    minBlockMinutes: DEFAULT_SETTINGS.minBlockMinutes,
    mergeGapSeconds: DEFAULT_SETTINGS.mergeGapSeconds,
  })

  constructor(
    private readonly reader: IActiveWindowReader = new OsActiveWindowReader(
      process.platform,
    ),
    private readonly pollIntervalMs: number = 10_000,
  ) {}

  activate(context: AddonContext): void {
    this.context = context

    context.contributions.settings.register(
      () => createWindowWatcherSettingsSchema(),
      {
        operationalListProviders: {
          'window-watcher.active-now': async () =>
            this.resolveActiveWindowNow(),
          'window-watcher.recent-sessions': async (request) =>
            this.resolveRecentSessions(request),
        },
        operationalActionHandlers: {
          'flush-current-block': async (request) =>
            this.handleFlushCurrentBlock(request),
          'ignore-app': async (request) => this.handleIgnoreApp(request),
          'convert-to-entry': async (request) =>
            this.handleConvertToEntry(request),
          'dismiss-session': async (request) =>
            this.handleDismissSession(request),
        },
        onApply: async ({ scope, values }) => {
          if (scope.kind === 'workspace') {
            this.activeWorkspaceId = scope.workspaceId
          }
          this.applySettings(parseSettings(values))
          return Either.success(undefined)
        },
      },
    )

    const unsubWorkspace = context.host.events.on(
      'workspace:changed',
      (payload) => {
        this.activeWorkspaceId = payload.currentWorkspaceId
        void this.refreshWorkspaceSettings(context, payload.currentWorkspaceId)
      },
    )
    this.cleanups.push(unsubWorkspace)

    const unsubIdle = context.host.events.on('system:idle', () => {
      const completed = this.tracker.onIdle(Date.now())
      if (completed !== null) {
        void this.handleCompletedBlock(completed)
      }
    })
    this.cleanups.push(unsubIdle)

    const unsubActive = context.host.events.on('system:active', () => {
      this.tracker.onActive()
    })
    this.cleanups.push(unsubActive)

    const unsubRuntime = context.core.runtime.onStateChanged((state) => {
      if (state === 'ready') {
        void this.initializeActiveWorkspace(context)
        this.startPolling()
        return
      }
      this.stopPolling()
    })
    this.cleanups.push(unsubRuntime)
  }

  deactivate(): void {
    this.stopPolling()

    const flushed = this.tracker.flush(Date.now())
    if (flushed !== null) {
      void this.handleCompletedBlock(flushed)
    }

    for (const cleanup of this.cleanups) {
      cleanup()
    }
    this.cleanups.length = 0
    this.context = null
    this.activeWorkspaceId = null
  }

  async resolveActiveWindowNow(): Promise<
    Either<AppError, AddonOperationalListResponse>
  > {
    const currentBlock = this.tracker.getCurrentBlock()
    const snapshotResult = await this.reader.readActiveWindow()
    const liveSnapshot = snapshotResult.isSuccess()
      ? snapshotResult.success
      : null

    let appName = ''
    let windowTitle = ''
    let durationSeconds = 0
    let timestamp = new Date().toISOString()

    if (currentBlock !== null) {
      appName = currentBlock.appName
      windowTitle = currentBlock.windowTitle
      durationSeconds = Math.max(
        0,
        Math.round((Date.now() - currentBlock.startedAtMs) / 1000),
      )
      timestamp = new Date(currentBlock.startedAtMs).toISOString()
    }

    if (liveSnapshot !== null) {
      appName = liveSnapshot.appName
      windowTitle = liveSnapshot.windowTitle
    }

    if (appName.length === 0) {
      return Either.success({ items: [], hasMore: false })
    }

    const ignored = isAppIgnored(appName, this.settings.ignoredApps)
    const statusLabel = ignored
      ? 'Ignorado pela lista de privacidade'
      : `Em foco há ${formatDurationLabel(durationSeconds)}`

    const item: AddonOperationalItem = {
      itemId: ACTIVE_NOW_ITEM_ID,
      title:
        windowTitle.length > 0 ? `${appName} — ${windowTitle}` : appName,
      subtitle: statusLabel,
      status: ignored ? 'interrupted' : 'pending',
      timestamp,
      durationSeconds,
      data: { appName, windowTitle },
      availableActions: ignored
        ? []
        : [
            {
              id: 'flush-current-block',
              label: 'Encerrar Bloco Agora',
              variant: 'default',
            },
            {
              id: 'ignore-app',
              label: 'Ignorar este App',
              variant: 'outline',
            },
          ],
    }

    return Either.success({ items: [item], hasMore: false })
  }

  async resolveRecentSessions(
    request: AddonOperationalListRequest,
  ): Promise<Either<AppError, AddonOperationalListResponse>> {
    const context = this.context
    if (context === null) {
      return Either.failure(AppError.Http(503, 'WATCHER_NOT_READY'))
    }

    const listed = await this.store.list(context, request.scope)
    if (listed.isFailure()) {
      return listed.forwardFailure()
    }

    const items: AddonOperationalItem[] = []
    for (const session of listed.success) {
      if (session.status === 'dismissed') continue

      const title =
        session.windowTitle.length > 0
          ? `${session.appName} — ${session.windowTitle}`
          : session.appName

      const actions =
        session.status === 'pending'
          ? [
              {
                id: 'convert-to-entry',
                label: 'Transformar em Apontamento',
                variant: 'default' as const,
              },
              {
                id: 'ignore-app',
                label: 'Ignorar App',
                variant: 'outline' as const,
              },
              {
                id: 'dismiss-session',
                label: 'Descartar',
                variant: 'destructive' as const,
              },
            ]
          : []

      items.push({
        itemId: session.itemId,
        title,
        subtitle: `Duração: ${formatDurationLabel(session.durationSeconds)}`,
        status: session.status === 'converted' ? 'resolved' : 'pending',
        timestamp: new Date(session.startedAtMs).toISOString(),
        durationSeconds: session.durationSeconds,
        data: {
          appName: session.appName,
          windowTitle: session.windowTitle,
        },
        availableActions: actions,
      })
    }

    return Either.success({ items, hasMore: false })
  }

  async handleFlushCurrentBlock(
    request: AddonExecuteOperationalActionRequest,
  ): Promise<Either<AppError, void>> {
    const context = this.context
    if (context === null) {
      return Either.failure(AppError.Http(503, 'WATCHER_NOT_READY'))
    }

    const flushed = this.tracker.flush(Date.now())
    if (flushed === null) {
      return Either.success(undefined)
    }

    return this.persistAndAutoSuggest(context, request.scope, flushed)
  }

  async handleIgnoreApp(
    request: AddonExecuteOperationalActionRequest,
  ): Promise<Either<AppError, void>> {
    const context = this.context
    if (context === null) {
      return Either.failure(AppError.Http(503, 'WATCHER_NOT_READY'))
    }

    let appToIgnore: string | null = null

    if (request.itemId === ACTIVE_NOW_ITEM_ID) {
      const current = this.tracker.getCurrentBlock()
      if (current !== null) {
        appToIgnore = current.appName
      }

      if (appToIgnore === null) {
        const snapshot = await this.reader.readActiveWindow()
        if (snapshot.isSuccess() && snapshot.success !== null) {
          appToIgnore = snapshot.success.appName
        }
      }
    }

    if (appToIgnore === null) {
      const listed = await this.store.list(context, request.scope)
      if (listed.isFailure()) {
        return listed.forwardFailure()
      }
      const session = listed.success.find(
        (item) => item.itemId === request.itemId,
      )
      if (session !== undefined) {
        appToIgnore = session.appName
        await this.store.updateStatus(
          context,
          request.scope,
          session.itemId,
          'dismissed',
        )
      }
    }

    if (appToIgnore === null || appToIgnore.trim().length === 0) {
      return Either.failure(AppError.ValidationError('APP_NAME_NOT_RESOLVED'))
    }

    const normalized = appToIgnore.trim().toLowerCase()
    if (!this.settings.ignoredApps.includes(normalized)) {
      this.settings = {
        ...this.settings,
        ignoredApps: [...this.settings.ignoredApps, normalized],
      }
    }

    return Either.success(undefined)
  }

  async handleConvertToEntry(
    request: AddonExecuteOperationalActionRequest,
  ): Promise<Either<AppError, void>> {
    const context = this.context
    if (context === null) {
      return Either.failure(AppError.Http(503, 'WATCHER_NOT_READY'))
    }

    const targetTask = parseDestination(request.payload?.['targetTask'])
    if (targetTask === null) {
      return Either.failure(
        AppError.ValidationError('TARGET_TASK_REFERENCE_REQUIRED'),
      )
    }

    const listed = await this.store.list(context, request.scope)
    if (listed.isFailure()) {
      return listed.forwardFailure()
    }

    const session = listed.success.find(
      (item) => item.itemId === request.itemId,
    )
    if (session === undefined) {
      return Either.failure(AppError.NotFound('WINDOW_SESSION_NOT_FOUND'))
    }

    const block: CompletedWindowBlock = {
      operationId: session.itemId,
      appName: session.appName,
      windowTitle: session.windowTitle,
      startedAtMs: session.startedAtMs,
      endedAtMs: session.endedAtMs,
      durationSeconds: session.durationSeconds,
    }

    const created = await this.createSuggestionForDestination(
      context,
      block,
      targetTask,
    )
    if (created.isFailure()) {
      return created.forwardFailure()
    }

    const updated = await this.store.updateStatus(
      context,
      request.scope,
      session.itemId,
      'converted',
    )
    if (updated.isFailure()) {
      return updated.forwardFailure()
    }

    return Either.success(undefined)
  }

  async handleDismissSession(
    request: AddonExecuteOperationalActionRequest,
  ): Promise<Either<AppError, void>> {
    const context = this.context
    if (context === null) {
      return Either.failure(AppError.Http(503, 'WATCHER_NOT_READY'))
    }

    const updated = await this.store.updateStatus(
      context,
      request.scope,
      request.itemId,
      'dismissed',
    )
    if (updated.isFailure()) {
      return updated.forwardFailure()
    }

    return Either.success(undefined)
  }

  private applySettings(next: WatcherSettings): void {
    this.settings = next
    this.tracker.updateConfig({
      minBlockMinutes: next.minBlockMinutes,
      mergeGapSeconds: next.mergeGapSeconds,
    })
  }

  private async initializeActiveWorkspace(
    context: AddonContext,
  ): Promise<void> {
    if (this.activeWorkspaceId !== null) return

    const workspaces = await context.core.workspaces.list()
    if (workspaces.isFailure()) return

    const configured = workspaces.success.filter(
      (ws) => ws.status === 'configured',
    )
    if (configured.length !== 1) return

    const onlyWorkspace = configured[0]
    this.activeWorkspaceId = onlyWorkspace.id
    await this.refreshWorkspaceSettings(context, onlyWorkspace.id)
  }

  private async refreshWorkspaceSettings(
    context: AddonContext,
    workspaceId: string,
  ): Promise<void> {
    const result = await context.host.vault.getSettings({
      kind: 'workspace',
      workspaceId,
    })
    if (result.isFailure()) return

    this.applySettings(parseSettings(result.success.values))
  }

  private startPolling(): void {
    if (this.pollTimer !== null) return

    this.pollTimer = setInterval(() => {
      void this.pollOnce()
    }, this.pollIntervalMs)
  }

  private stopPolling(): void {
    if (this.pollTimer === null) return

    clearInterval(this.pollTimer)
    this.pollTimer = null
  }

  private async pollOnce(): Promise<void> {
    if (!this.settings.enabled) return

    const snapshotResult = await this.reader.readActiveWindow()
    if (snapshotResult.isFailure()) return

    const snapshot = snapshotResult.success
    if (
      snapshot !== null &&
      isAppIgnored(snapshot.appName, this.settings.ignoredApps)
    ) {
      const completed = this.tracker.recordSample(null, Date.now())
      if (completed !== null) {
        await this.handleCompletedBlock(completed)
      }
      return
    }

    const completed = this.tracker.recordSample(snapshot, Date.now())
    if (completed !== null) {
      await this.handleCompletedBlock(completed)
    }
  }

  private async handleCompletedBlock(
    block: CompletedWindowBlock,
  ): Promise<Either<AppError, void>> {
    const context = this.context
    const workspaceId = this.activeWorkspaceId
    if (context === null || workspaceId === null) {
      return Either.failure(AppError.Http(503, 'WATCHER_NOT_READY'))
    }

    const scope: AddonVaultScope = { kind: 'workspace', workspaceId }
    return this.persistAndAutoSuggest(context, scope, block)
  }

  private async persistAndAutoSuggest(
    context: AddonContext,
    scope: AddonVaultScope,
    block: CompletedWindowBlock,
  ): Promise<Either<AppError, void>> {
    const matchedRule = matchWindowRule(
      block.appName,
      block.windowTitle,
      this.settings.rules,
    )
    const destination =
      matchedRule !== null
        ? matchedRule.destination
        : this.settings.defaultDestination

    const sessionRecord: CapturedWindowSession = {
      itemId: block.operationId,
      appName: block.appName,
      windowTitle: block.windowTitle,
      startedAtMs: block.startedAtMs,
      endedAtMs: block.endedAtMs,
      durationSeconds: block.durationSeconds,
      status: 'pending',
    }

    const saved = await this.store.save(context, scope, sessionRecord)
    if (saved.isFailure()) {
      return saved.forwardFailure()
    }

    if (destination === null) {
      return Either.success(undefined)
    }

    const suggested = await this.createSuggestionForDestination(
      context,
      block,
      destination,
    )
    if (suggested.isFailure()) {
      return suggested.forwardFailure()
    }

    await this.store.updateStatus(context, scope, block.operationId, 'converted')
    return Either.success(undefined)
  }

  private async createSuggestionForDestination(
    context: AddonContext,
    block: CompletedWindowBlock,
    destination: TaskDestinationSetting,
  ): Promise<Either<AppError, void>> {
    if (
      this.activeWorkspaceId !== null &&
      destination.workspaceId !== this.activeWorkspaceId
    ) {
      return Either.failure(
        AppError.ValidationError('CROSS_WORKSPACE_SUGGESTION_FORBIDDEN'),
      )
    }

    const taskResult = await context.core.tasks.get(destination)
    if (taskResult.isFailure()) {
      return taskResult.forwardFailure()
    }

    const metadataResult = await context.core.metadata.get(destination)
    if (metadataResult.isFailure()) {
      return metadataResult.forwardFailure()
    }

    const activity = this.resolveActivity(
      metadataResult.success.values.activities,
      destination.activityId,
    )
    if (activity === null) {
      return Either.failure(AppError.ValidationError('ACTIVITY_NOT_FOUND'))
    }

    const scope: CoreConnectionScope = {
      workspaceId: destination.workspaceId,
      connectionInstanceId: destination.connectionInstanceId,
    }
    const memberResult = await context.core.members.getCurrentUser(scope)
    if (memberResult.isFailure()) {
      return memberResult.forwardFailure()
    }

    const label =
      block.windowTitle.length > 0
        ? `[Janela] ${block.appName} — ${block.windowTitle}`
        : `[Janela] ${block.appName}`

    const created = await context.core.timeEntries.createSuggestion(
      destination.workspaceId,
      {
        connectionInstanceId: destination.connectionInstanceId,
        dataSourceId: taskResult.success.dataSourceId,
        taskId: taskResult.success.taskId,
        userId: memberResult.success.id,
        userName: memberResult.success.name,
        activityId: activity.id,
        activityName: activity.name,
        timeSpentSeconds: block.durationSeconds,
        startDate: new Date(block.startedAtMs).toISOString(),
        endDate: new Date(block.endedAtMs).toISOString(),
        comments: label,
      },
      {
        commandId: block.operationId,
        entryId: block.operationId,
      },
    )

    if (created.isFailure()) {
      return created.forwardFailure()
    }

    return Either.success(undefined)
  }

  private resolveActivity(
    activities: readonly { id: string; name: string }[],
    preferredActivityId: string | undefined,
  ): { id: string; name: string } | null {
    if (preferredActivityId !== undefined) {
      const explicit = activities.find((item) => item.id === preferredActivityId)
      if (explicit !== undefined) return explicit
    }

    if (activities.length === 1) {
      return activities[0]
    }

    return null
  }
}

export default new WindowWatcherAddon()
