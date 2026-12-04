import { describe, expect, it } from 'vitest'

import {
  parseWinEventLine,
  Win32WindowEventWatcher,
} from '../src/window-event-watcher'

describe('Win32WindowEventWatcher', () => {
  it('parses tab-separated foreground window events into ActiveWindowSnapshot', () => {
    const parsed = parseWinEventLine(
      'chrome\tGitHub - Pull Requests\t4210\tC:\\Program Files\\Google\\Chrome\\chrome.exe',
    )

    expect(parsed).toEqual({
      appName: 'chrome',
      windowTitle: 'GitHub - Pull Requests',
      processId: 4210,
      executablePath: 'C:\\Program Files\\Google\\Chrome\\chrome.exe',
    })
  })

  it('ignores empty lines and handles missing pid/executable', () => {
    expect(parseWinEventLine('   ')).toBeNull()
    expect(parseWinEventLine('Code\tmetric')).toEqual({
      appName: 'Code',
      windowTitle: 'metric',
    })
  })

  it('reports unsupported on non-win32 platforms and invokes fallback callback', () => {
    const watcher = new Win32WindowEventWatcher('linux')
    expect(watcher.isSupported()).toBe(false)

    let fallbackCalled = false
    const stop = watcher.start(
      () => {},
      () => {
        fallbackCalled = true
      },
    )
    expect(fallbackCalled).toBe(true)
    stop()
  })
})
