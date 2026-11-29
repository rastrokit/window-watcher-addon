import { describe, expect, it } from 'vitest'

import { WindowSessionTracker } from '../src/session-tracker'

describe('WindowSessionTracker', () => {
  it('coalesces micro-switches within the same app and emits block >= minBlockMinutes', () => {
    const tracker = new WindowSessionTracker({
      minBlockMinutes: 5,
      mergeGapSeconds: 90,
    })

    const t0 = 1_000_000
    expect(
      tracker.recordSample(
        { appName: 'Code', windowTitle: 'metric - index.ts' },
        t0,
      ),
    ).toBeNull()

    // Title changes inside VS Code within mergeGapSeconds
    expect(
      tracker.recordSample(
        { appName: 'Code', windowTitle: 'metric - SystemIdleMonitor.ts' },
        t0 + 60_000,
      ),
    ).toBeNull()

    // 6 minutes later, user switches to another app -> emits VS Code block
    const completed = tracker.recordSample(
      { appName: 'chrome', windowTitle: 'Redmine #412' },
      t0 + 360_000,
    )

    expect(completed).not.toBeNull()
    expect(completed!.appName).toBe('Code')
    expect(completed!.durationSeconds).toBe(360)
  })

  it('discards short blocks below minBlockMinutes', () => {
    const tracker = new WindowSessionTracker({
      minBlockMinutes: 5,
      mergeGapSeconds: 90,
    })

    const t0 = 2_000_000
    tracker.recordSample({ appName: 'Slack', windowTitle: 'general' }, t0)

    const completed = tracker.recordSample(
      { appName: 'Code', windowTitle: 'rastro' },
      t0 + 120_000,
    )
    expect(completed).toBeNull()
  })

  it('closes active block on idle and ignores samples until active again', () => {
    const tracker = new WindowSessionTracker({
      minBlockMinutes: 5,
      mergeGapSeconds: 90,
    })

    const t0 = 3_000_000
    tracker.recordSample({ appName: 'Code', windowTitle: 'rastro' }, t0)

    const idleBlock = tracker.onIdle(t0 + 400_000)
    expect(idleBlock).not.toBeNull()
    expect(idleBlock!.durationSeconds).toBe(400)

    // While idle, samples are ignored
    expect(
      tracker.recordSample({ appName: 'Code', windowTitle: 'rastro' }, t0 + 500_000),
    ).toBeNull()

    tracker.onActive()
    expect(
      tracker.recordSample({ appName: 'Code', windowTitle: 'rastro' }, t0 + 600_000),
    ).toBeNull()
  })
})
