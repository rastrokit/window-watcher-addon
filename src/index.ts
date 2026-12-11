import {
  type AddonContext,
  type AddonExecuteOperationalActionRequest,
  type AddonObserverSnapshot,
  type AddonObserverTimelineItem,
  type AddonObserverTimelineResponse,
  type AddonOperationalItem,
  type AddonOperationalListResponse,
  type AddonSettingsValues,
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
  type CompletedWindowBlock,
  WindowSessionTracker,
} from './session-tracker'
import { createWindowWatcherSettingsSchema } from './settings-schema'
import {
  type IActiveWindowEventWatcher,
  Win32WindowEventWatcher,
} from './window-event-watcher'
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

function toLocalDateKey(ms: number): string {
  const date = new Date(ms)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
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
  private stopEventWatcher: (() => void) | null = null
  private activeWorkspaceId: string | null = null
  private settings: WatcherSettings = DEFAULT_SETTINGS
  private readonly cleanups: (() => void)[] = []
  private readonly recentBlocks: Array<{
    readonly block: CompletedWindowBlock
    readonly iconDataUrl?: string
  }> = []
  private readonly timelineBlocks: Array<{
    readonly block: CompletedWindowBlock
    readonly iconDataUrl?: string
  }> = []
  private readonly tracker = new WindowSessionTracker({
    minBlockMinutes: DEFAULT_SETTINGS.minBlockMinutes,
    mergeGapSeconds: DEFAULT_SETTINGS.mergeGapSeconds,
  })

  constructor(
    private readonly reader: IActiveWindowReader = new OsActiveWindowReader(
      process.platform,
    ),
    private readonly pollIntervalMs: number = 10_000,
    private readonly eventWatcher: IActiveWindowEventWatcher = new Win32WindowEventWatcher(
      process.platform,
    ),
  ) {}

  activate(context: AddonContext): void {
    this.context = context

    context.contributions.settings.register(
      () => createWindowWatcherSettingsSchema(),
      {
        operationalListProviders: {
          'window-watcher.active-now': async () =>
            this.resolveActiveWindowNow(),
        },
        observerSnapshotProvider: async () => this.resolveObserverSnapshot(),
        observerTimelineProvider: async ({ date }) =>
          this.resolveObserverTimeline(date),
        operationalActionHandlers: {
          'ignore-app': async (request) => this.handleIgnoreApp(request),
          'toggle-capture': async () => this.handleToggleCapture(),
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
        void this.recordCompletedBlock(completed)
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
      void this.emitSuggestion(flushed)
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
    let processId: number | undefined = undefined
    let executablePath: string | undefined = undefined
    let iconDataUrl: string | undefined = undefined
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
      processId = liveSnapshot.processId
      executablePath = liveSnapshot.executablePath
      iconDataUrl = liveSnapshot.iconDataUrl
    }

    if (appName.length === 0) {
      return Either.success({ items: [], hasMore: false })
    }

    const ignored = isAppIgnored(appName, this.settings.ignoredApps)
    const matchedRule = matchWindowRule(
      appName,
      windowTitle,
      this.settings.rules,
    )

    let statusLabel = `Em foco há ${formatDurationLabel(durationSeconds)}`
    if (!this.settings.enabled) {
      statusLabel = 'Captura pausada nas configurações'
    }
    if (ignored) {
      statusLabel = 'Ignorado pela lista de privacidade'
    }

    const data: Record<string, string | number | boolean> = {
      appName,
      windowTitle,
      platform: process.platform,
      matchedRule: matchedRule !== null ? matchedRule.name : 'Nenhuma regra',
      hasIcon: iconDataUrl !== undefined,
    }
    if (processId !== undefined) {
      data['processId'] = processId
    }
    if (executablePath !== undefined) {
      data['executablePath'] = executablePath
    }

    const item: AddonOperationalItem = {
      itemId: ACTIVE_NOW_ITEM_ID,
      title:
        windowTitle.length > 0 ? `${appName} — ${windowTitle}` : appName,
      subtitle: statusLabel,
      ...(iconDataUrl !== undefined ? { iconUrl: iconDataUrl } : {}),
      status: ignored || !this.settings.enabled ? 'interrupted' : 'pending',
      timestamp,
      durationSeconds,
      data,
      availableActions: ignored
        ? [
            {
              id: 'toggle-capture',
              label: this.settings.enabled ? 'Pausar Captura' : 'Retomar Captura',
              variant: 'outline',
            },
          ]
        : [
            {
              id: 'ignore-app',
              label: 'Ignorar este App',
              variant: 'outline',
            },
            {
              id: 'toggle-capture',
              label: this.settings.enabled ? 'Pausar Captura' : 'Retomar Captura',
              variant: 'outline',
            },
          ],
    }

    return Either.success({ items: [item], hasMore: false })
  }

  async resolveObserverSnapshot(): Promise<
    Either<AppError, AddonObserverSnapshot>
  > {
    const liveResult = await this.resolveActiveWindowNow()
    if (liveResult.isFailure()) {
      return liveResult.forwardFailure()
    }

    const recentItems: AddonOperationalItem[] = this.recentBlocks.map(
      ({ block, iconDataUrl }) => ({
        itemId: block.operationId,
        title:
          block.windowTitle.length > 0
            ? `${block.appName} — ${block.windowTitle}`
            : block.appName,
        subtitle: `Capturado (${formatDurationLabel(block.durationSeconds)})`,
        ...(iconDataUrl !== undefined ? { iconUrl: iconDataUrl } : {}),
        status: 'resolved',
        timestamp: new Date(block.startedAtMs).toISOString(),
        durationSeconds: block.durationSeconds,
        data: { appName: block.appName },
        availableActions: [],
      }),
    )

    return Either.success({
      status: this.settings.enabled ? 'active' : 'paused',
      statusLabel: this.settings.enabled ? 'Observando' : 'Pausado',
      items: liveResult.success.items,
      recentItems,
    })
  }

  async resolveObserverTimeline(
    date: string,
  ): Promise<Either<AppError, AddonObserverTimelineResponse>> {
    const items: AddonObserverTimelineItem[] = []

    for (const { block, iconDataUrl } of this.timelineBlocks) {
      if (toLocalDateKey(block.startedAtMs) !== date) continue

      const startedIso = new Date(block.startedAtMs).toISOString()

      items.push({
        itemId: block.operationId,
        title:
          block.windowTitle.length > 0
            ? `${block.appName} — ${block.windowTitle}`
            : block.appName,
        subtitle: `Capturado (${formatDurationLabel(block.durationSeconds)})`,
        ...(iconDataUrl !== undefined ? { iconUrl: iconDataUrl } : {}),
        startedAt: startedIso,
        endedAt: new Date(block.endedAtMs).toISOString(),
        durationSeconds: block.durationSeconds,
        availableActions: [],
        metadata: { durationMeasured: true },
      })
    }

    const current = this.tracker.getCurrentBlock()
    if (current !== null) {
      if (toLocalDateKey(current.startedAtMs) === date) {
        const startedIso = new Date(current.startedAtMs).toISOString()
        const nowMs = Date.now()
        const durationSeconds = Math.max(
          1,
          Math.round((nowMs - current.startedAtMs) / 1000),
        )
        items.push({
          itemId: `live-${current.startedAtMs}`,
          title:
            current.windowTitle.length > 0
              ? `${current.appName} — ${current.windowTitle}`
              : current.appName,
          subtitle: 'Em foco agora',
          ...(current.iconDataUrl !== undefined
            ? { iconUrl: current.iconDataUrl }
            : {}),
          startedAt: startedIso,
          endedAt: new Date(nowMs).toISOString(),
          durationSeconds,
          availableActions: [],
          metadata: { isLive: true },
        })
      }
    }

    return Either.success({ items })
  }

  async handleToggleCapture(): Promise<Either<AppError, void>> {
    this.settings = {
      ...this.settings,
      enabled: !this.settings.enabled,
    }
    return Either.success(undefined)
  }

  async handleIgnoreApp(
    request: AddonExecuteOperationalActionRequest,
  ): Promise<Either<AppError, void>> {
    if (request.itemId !== ACTIVE_NOW_ITEM_ID) {
      return Either.failure(AppError.NotFound('ACTIVE_WINDOW_ITEM_NOT_FOUND'))
    }

    let appToIgnore: string | null = null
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
    if (this.stopEventWatcher === null && this.eventWatcher.isSupported()) {
      this.stopEventWatcher = this.eventWatcher.start(
        (snapshot) => {
          void this.handleObservedSnapshot(snapshot)
        },
        () => {
          this.stopEventWatcher = null
          this.startIntervalPolling()
        },
      )
      return
    }

    this.startIntervalPolling()
  }

  private startIntervalPolling(): void {
    if (this.pollTimer !== null) return

    this.pollTimer = setInterval(() => {
      void this.pollOnce()
    }, this.pollIntervalMs)
  }

  private stopPolling(): void {
    if (this.stopEventWatcher !== null) {
      this.stopEventWatcher()
      this.stopEventWatcher = null
    }

    if (this.pollTimer === null) return

    clearInterval(this.pollTimer)
    this.pollTimer = null
  }

  private async pollOnce(): Promise<void> {
    if (!this.settings.enabled) return

    const snapshotResult = await this.reader.readActiveWindow()
    if (snapshotResult.isFailure()) return

    await this.handleObservedSnapshot(snapshotResult.success)
  }

  private async handleObservedSnapshot(
    snapshot: {
      readonly appName: string
      readonly windowTitle: string
      readonly executablePath?: string
      readonly iconDataUrl?: string
    } | null,
  ): Promise<void> {
    if (!this.settings.enabled) return

    if (
      snapshot !== null &&
      isAppIgnored(snapshot.appName, this.settings.ignoredApps)
    ) {
      const completed = this.tracker.recordSample(null, Date.now())
      if (completed !== null) {
        await this.recordCompletedBlock(completed)
      }
      return
    }

    let enrichedSnapshot = snapshot
    if (
      snapshot !== null &&
      snapshot.iconDataUrl === undefined &&
      snapshot.executablePath !== undefined &&
      this.reader.resolveIconForExecutable !== undefined
    ) {
      const resolvedIcon = await this.reader.resolveIconForExecutable(
        snapshot.executablePath,
      )
      if (resolvedIcon !== null) {
        enrichedSnapshot = {
          ...snapshot,
          iconDataUrl: resolvedIcon,
        }
      }
    }

    const completed = this.tracker.recordSample(enrichedSnapshot, Date.now())
    if (completed !== null) {
      await this.recordCompletedBlock(completed)
    }
  }

  private async recordCompletedBlock(
    completed: CompletedWindowBlock,
  ): Promise<void> {
    this.recentBlocks.unshift({
      block: completed,
      iconDataUrl: completed.iconDataUrl,
    })
    if (this.recentBlocks.length > 3) {
      this.recentBlocks.length = 3
    }

    this.timelineBlocks.push({
      block: completed,
      iconDataUrl: completed.iconDataUrl,
    })
    if (this.timelineBlocks.length > 200) {
      this.timelineBlocks.shift()
    }

    await this.emitSuggestion(completed)
  }

  private async emitSuggestion(
    block: CompletedWindowBlock,
  ): Promise<Either<AppError, void>> {
    if (block.durationSeconds < this.settings.minBlockMinutes * 60) {
      return Either.success(undefined)
    }
    const context = this.context
    const workspaceId = this.activeWorkspaceId
    if (context === null || workspaceId === null) {
      return Either.failure(AppError.Http(503, 'WATCHER_NOT_READY'))
    }

    const matchedRule = matchWindowRule(
      block.appName,
      block.windowTitle,
      this.settings.rules,
    )
    const destination =
      matchedRule !== null
        ? matchedRule.destination
        : this.settings.defaultDestination

    if (destination === null) {
      return Either.success(undefined)
    }

    if (destination.workspaceId !== workspaceId) {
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
