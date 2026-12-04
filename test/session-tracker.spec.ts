import { describe, expect, it } from 'vitest'

import { WindowSessionTracker } from '../src/session-tracker'

describe('WindowSessionTracker', () => {
  it('separates different window titles even within the same app', () => {
    const tracker = new WindowSessionTracker({
      minBlockMinutes: 5,
      mergeGapSeconds: 90,
      minTimelineSeconds: 10,
    })

    const t0 = 1_000_000
    expect(
      tracker.recordSample(
        { appName: 'chrome', windowTitle: 'GitHub - Pull Requests' },
        t0,
      ),
    ).toBeNull()

    // 2 minutes later, user switches to another tab/window in Chrome
    const firstCompleted = tracker.recordSample(
      { appName: 'chrome', windowTitle: 'Figma - Monitoring Redesign' },
      t0 + 120_000,
    )

    expect(firstCompleted).not.toBeNull()
    expect(firstCompleted!.appName).toBe('chrome')
    expect(firstCompleted!.windowTitle).toBe('GitHub - Pull Requests')
    expect(firstCompleted!.durationSeconds).toBe(120)

    // 3 minutes later, user switches to VS Code
    const secondCompleted = tracker.recordSample(
      { appName: 'Code', windowTitle: 'metric - monitoring.tsx' },
      t0 + 300_000,
    )

    expect(secondCompleted).not.toBeNull()
    expect(secondCompleted!.appName).toBe('chrome')
    expect(secondCompleted!.windowTitle).toBe('Figma - Monitoring Redesign')
    expect(secondCompleted!.durationSeconds).toBe(180)
  })

  it('keeps blocks >= minTimelineSeconds (even below minBlockMinutes) and discards micro-noise', () => {
    const tracker = new WindowSessionTracker({
      minBlockMinutes: 5,
      mergeGapSeconds: 90,
      minTimelineSeconds: 10,
    })

    const t0 = 2_000_000
    tracker.recordSample({ appName: 'Slack', windowTitle: 'general' }, t0)

    // 4 seconds switch -> micro-noise discarded
    const noise = tracker.recordSample(
      { appName: 'Code', windowTitle: 'rastro' },
      t0 + 4_000,
    )
    expect(noise).toBeNull()

    // 45 seconds block -> emitted for timeline even though < 5 min
    const shortBlock = tracker.recordSample(
      { appName: 'chrome', windowTitle: 'Docs' },
      t0 + 49_000,
    )
    expect(shortBlock).not.toBeNull()
    expect(shortBlock!.appName).toBe('Code')
    expect(shortBlock!.durationSeconds).toBe(45)
  })

  it('tolerates transient null samples within mergeGapSeconds for the same window', () => {
    const tracker = new WindowSessionTracker({
      minBlockMinutes: 5,
      mergeGapSeconds: 90,
      minTimelineSeconds: 10,
    })

    const t0 = 2_500_000
    tracker.recordSample({ appName: 'Code', windowTitle: 'metric' }, t0)
    expect(tracker.recordSample(null, t0 + 20_000)).toBeNull()
    expect(
      tracker.recordSample({ appName: 'Code', windowTitle: 'metric' }, t0 + 40_000),
    ).toBeNull()

    const completed = tracker.flush(t0 + 100_000)
    expect(completed).not.toBeNull()
    expect(completed!.durationSeconds).toBe(100)
  })

  it('closes active block on idle and ignores samples until active again', () => {
    const tracker = new WindowSessionTracker({
      minBlockMinutes: 5,
      mergeGapSeconds: 90,
      minTimelineSeconds: 10,
    })

    const t0 = 3_000_000
    tracker.recordSample({ appName: 'Code', windowTitle: 'rastro' }, t0)

    const idleBlock = tracker.onIdle(t0 + 400_000)
    expect(idleBlock).not.toBeNull()
    expect(idleBlock!.durationSeconds).toBe(400)

    // While idle, samples are ignored
    expect(
      tracker.recordSample(
        { appName: 'Code', windowTitle: 'rastro' },
        t0 + 500_000,
      ),
    ).toBeNull()

    tracker.onActive()
    expect(
      tracker.recordSample(
        { appName: 'Code', windowTitle: 'rastro' },
        t0 + 600_000,
      ),
    ).toBeNull()
  })
})
