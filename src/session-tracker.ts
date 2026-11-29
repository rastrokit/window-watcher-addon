import type { ActiveWindowSnapshot } from './window-reader'

export interface CompletedWindowBlock {
  readonly operationId: string
  readonly appName: string
  readonly windowTitle: string
  readonly startedAtMs: number
  readonly endedAtMs: number
  readonly durationSeconds: number
}

export interface WindowSessionTrackerConfig {
  readonly minBlockMinutes: number
  readonly mergeGapSeconds: number
}

export interface ActiveBlockSnapshot {
  readonly appName: string
  readonly windowTitle: string
  readonly startedAtMs: number
  readonly lastSeenAtMs: number
}

interface ActiveBlockState {
  appName: string
  windowTitle: string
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
      this.currentBlock.lastSeenAtMs = atMs
      return null
    }

    const gapSeconds = Math.round(
      (atMs - this.currentBlock.lastSeenAtMs) / 1000,
    )
    const sameApp =
      this.currentBlock.appName.toLowerCase() === snapshot.appName.toLowerCase()

    if (sameApp && gapSeconds <= this.config.mergeGapSeconds) {
      this.currentBlock.windowTitle = snapshot.windowTitle
      this.currentBlock.lastSeenAtMs = atMs
      return null
    }

    const completed = this.flush(atMs)
    this.currentBlock = {
      appName: snapshot.appName,
      windowTitle: snapshot.windowTitle,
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
    const minSeconds = this.config.minBlockMinutes * 60
    if (durationSeconds < minSeconds) {
      return null
    }

    return {
      operationId: `window-watcher:${block.startedAtMs}:${endedAtMs}:${block.appName}`,
      appName: block.appName,
      windowTitle: block.windowTitle,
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
