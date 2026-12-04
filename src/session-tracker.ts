import type { ActiveWindowSnapshot } from './window-reader'

export interface CompletedWindowBlock {
  readonly operationId: string
  readonly appName: string
  readonly windowTitle: string
  readonly iconDataUrl?: string
  readonly startedAtMs: number
  readonly endedAtMs: number
  readonly durationSeconds: number
}

export interface WindowSessionTrackerConfig {
  readonly minBlockMinutes: number
  readonly mergeGapSeconds: number
  readonly minTimelineSeconds?: number
}

const DEFAULT_MIN_TIMELINE_SECONDS = 10

export interface ActiveBlockSnapshot {
  readonly appName: string
  readonly windowTitle: string
  readonly iconDataUrl?: string
  readonly startedAtMs: number
  readonly lastSeenAtMs: number
}

interface ActiveBlockState {
  appName: string
  windowTitle: string
  iconDataUrl?: string
  startedAtMs: number
  lastSeenAtMs: number
}

/**
 * Coalesces active window samples into clean work blocks, filtering micro-switches
 * and closing blocks cleanly when the user becomes idle (`system:idle`).
 */
export class WindowSessionTracker {
  private currentBlock: ActiveBlockState | null = null
  private isIdle = false

  constructor(private config: WindowSessionTrackerConfig) {}

  getCurrentBlock(): ActiveBlockSnapshot | null {
    if (this.currentBlock === null) return null

    return {
      appName: this.currentBlock.appName,
      windowTitle: this.currentBlock.windowTitle,
      iconDataUrl: this.currentBlock.iconDataUrl,
      startedAtMs: this.currentBlock.startedAtMs,
      lastSeenAtMs: this.currentBlock.lastSeenAtMs,
    }
  }

  updateConfig(config: WindowSessionTrackerConfig): void {
    this.config = config
  }

  onIdle(atMs: number): CompletedWindowBlock | null {
    this.isIdle = true
    return this.flush(atMs)
  }

  onActive(): void {
    this.isIdle = false
  }

  recordSample(
    snapshot: ActiveWindowSnapshot | null,
    atMs: number,
  ): CompletedWindowBlock | null {
    if (this.isIdle) return null

    if (snapshot === null) {
      return this.flushIfGapExceeded(atMs)
    }

    if (this.currentBlock === null) {
      this.currentBlock = {
        appName: snapshot.appName,
        windowTitle: snapshot.windowTitle,
        iconDataUrl: snapshot.iconDataUrl,
        startedAtMs: atMs,
        lastSeenAtMs: atMs,
      }
      return null
    }

    const sameContext =
      this.currentBlock.appName.toLowerCase() ===
        snapshot.appName.toLowerCase() &&
      this.currentBlock.windowTitle === snapshot.windowTitle

    if (sameContext) {
      if (
        this.currentBlock.iconDataUrl === undefined &&
        snapshot.iconDataUrl !== undefined
      ) {
        this.currentBlock.iconDataUrl = snapshot.iconDataUrl
      }
      this.currentBlock.lastSeenAtMs = atMs
      return null
    }

    const completed = this.flush(atMs)
    this.currentBlock = {
      appName: snapshot.appName,
      windowTitle: snapshot.windowTitle,
      iconDataUrl: snapshot.iconDataUrl,
      startedAtMs: atMs,
      lastSeenAtMs: atMs,
    }
    return completed
  }

  flush(endedAtMs: number): CompletedWindowBlock | null {
    const block = this.currentBlock
    this.currentBlock = null
    if (block === null) return null

    const durationSeconds = Math.max(
      0,
      Math.round((endedAtMs - block.startedAtMs) / 1000),
    )
    const minSeconds =
      this.config.minTimelineSeconds !== undefined
        ? this.config.minTimelineSeconds
        : DEFAULT_MIN_TIMELINE_SECONDS

    if (durationSeconds < minSeconds) {
      return null
    }

    return {
      operationId: `window-watcher:${block.startedAtMs}:${endedAtMs}:${block.appName}`,
      appName: block.appName,
      windowTitle: block.windowTitle,
      ...(block.iconDataUrl !== undefined
        ? { iconDataUrl: block.iconDataUrl }
        : {}),
      startedAtMs: block.startedAtMs,
      endedAtMs,
      durationSeconds,
    }
  }

  private flushIfGapExceeded(atMs: number): CompletedWindowBlock | null {
    if (this.currentBlock === null) return null

    const gapSeconds = Math.round(
      (atMs - this.currentBlock.lastSeenAtMs) / 1000,
    )
    if (gapSeconds <= this.config.mergeGapSeconds) {
      return null
    }

    return this.flush(this.currentBlock.lastSeenAtMs)
  }
}
