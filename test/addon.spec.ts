import {
  type AddonContext,
  type AddonSettingsRegisterOptions,
  type AddonSettingsSchemaProvider,
  Either,
} from '@rastrokit/sdk'
import { describe, expect, it, vi } from 'vitest'

import { WindowWatcherAddon } from '../src/index'
import type { IActiveWindowEventWatcher } from '../src/window-event-watcher'
import type {
  ActiveWindowSnapshot,
  IActiveWindowReader,
} from '../src/window-reader'

const disabledEventWatcher: IActiveWindowEventWatcher = {
  isSupported: () => false,
  start: () => () => {},
}

describe('WindowWatcherAddon operational UI & actions', () => {
  it('registers schema provider and serves active window & recent sessions', async () => {
    const vaultMap = new Map<string, string>()
    let registeredProvider: AddonSettingsSchemaProvider | null = null
    let registeredOptions: AddonSettingsRegisterOptions | null = null

    const mockContext = {
      core: {
        runtime: {
          onStateChanged: vi.fn(() => () => {}),
        },
        workspaces: {
          list: vi.fn(async () => Either.success([])),
        },
      },
      contributions: {
        settings: {
          register: vi.fn(
            (
              provider: AddonSettingsSchemaProvider,
              options?: AddonSettingsRegisterOptions,
            ) => {
              registeredProvider = provider
              registeredOptions = options ?? null
            },
          ),
        },
      },
      host: {
        events: {
          on: vi.fn(() => () => {}),
        },
        vault: {
          get: vi.fn(async (_scope, key: string) =>
            Either.success(vaultMap.get(key) ?? null),
          ),
          set: vi.fn(async (_scope, key: string, val: string) => {
            vaultMap.set(key, val)
            return Either.success(undefined)
          }),
          getSettings: vi.fn(async () =>
            Either.success({ revision: 1, values: {} }),
          ),
        },
      },
    } as unknown as AddonContext

    const mockReader: IActiveWindowReader = {
      readActiveWindow: async () =>
        Either.success({
          appName: 'Code',
          windowTitle: 'rastro - index.ts',
        }),
    }

    const addon = new WindowWatcherAddon(mockReader, 60_000)
    addon.activate(mockContext)

    expect(typeof registeredProvider).toBe('function')
    const schemaProvider = registeredProvider as unknown as () => unknown
    const schema = await schemaProvider()
    expect(Array.isArray(schema)).toBe(true)

    const liveList =
      await registeredOptions!.operationalListProviders![
        'window-watcher.active-now'
      ]!({
        providerId: 'window-watcher.active-now',
        scope: { kind: 'workspace', workspaceId: 'ws-1' },
      })
    expect(liveList.isSuccess()).toBe(true)
    if (liveList.isSuccess()) {
      expect(liveList.success.items).toHaveLength(1)
      expect(liveList.success.items[0]?.title).toBe('Code — rastro - index.ts')
      expect(liveList.success.items[0]?.status).toBe('pending')
    }

    // Ignoring the active app updates list status to interrupted
    const ignoreRes =
      await registeredOptions!.operationalActionHandlers!['ignore-app']!({
        providerId: 'window-watcher.active-now',
        scope: { kind: 'workspace', workspaceId: 'ws-1' },
        itemId: 'active-window-now',
        actionId: 'ignore-app',
      })
    expect(ignoreRes.isSuccess()).toBe(true)

    const liveAfterIgnore =
      await registeredOptions!.operationalListProviders![
        'window-watcher.active-now'
      ]!({
        providerId: 'window-watcher.active-now',
        scope: { kind: 'workspace', workspaceId: 'ws-1' },
      })
    if (liveAfterIgnore.isSuccess()) {
      expect(liveAfterIgnore.success.items[0]?.status).toBe('interrupted')
    }

    addon.deactivate()
  })

  it('produces separate timeline blocks when switching windows within the same app', async () => {
    vi.useFakeTimers()
    const baseDate = new Date(2026, 10, 30, 10, 0, 0)
    vi.setSystemTime(baseDate)

    let onRuntimeStateChanged: ((state: string) => void) | null = null
    let registeredOptions: AddonSettingsRegisterOptions | null = null

    const mockContext = {
      core: {
        runtime: {
          onStateChanged: vi.fn((cb: (state: string) => void) => {
            onRuntimeStateChanged = cb
            return () => {}
          }),
        },
        workspaces: {
          list: vi.fn(async () => Either.success([])),
        },
      },
      contributions: {
        settings: {
          register: vi.fn(
            (
              _provider: AddonSettingsSchemaProvider,
              options?: AddonSettingsRegisterOptions,
            ) => {
              registeredOptions = options ?? null
            },
          ),
        },
      },
      host: {
        events: {
          on: vi.fn(() => () => {}),
        },
        vault: {
          getSettings: vi.fn(async () =>
            Either.success({ revision: 1, values: {} }),
          ),
        },
      },
    } as unknown as AddonContext

    let activeSnapshot = {
      appName: 'chrome',
      windowTitle: 'GitHub PR #42',
    }
    const mockReader: IActiveWindowReader = {
      readActiveWindow: async () => Either.success(activeSnapshot),
    }

    const addon = new WindowWatcherAddon(
      mockReader,
      10_000,
      disabledEventWatcher,
    )
    addon.activate(mockContext)
    onRuntimeStateChanged!('ready')

    // 60s in Chrome (GitHub)
    await vi.advanceTimersByTimeAsync(10_000)
    await vi.advanceTimersByTimeAsync(60_000)

    // Switch tab/window inside Chrome -> Figma for 60s
    activeSnapshot = {
      appName: 'chrome',
      windowTitle: 'Figma Redesign',
    }
    await vi.advanceTimersByTimeAsync(10_000)
    await vi.advanceTimersByTimeAsync(60_000)

    // Switch to VS Code
    activeSnapshot = {
      appName: 'Code',
      windowTitle: 'monitoring.tsx',
    }
    await vi.advanceTimersByTimeAsync(10_000)

    const timelineResult =
      await registeredOptions!.observerTimelineProvider!({
        scope: { kind: 'workspace', workspaceId: 'ws-1' },
        date: '2026-11-30',
      })

    expect(timelineResult.isSuccess()).toBe(true)
    if (timelineResult.isSuccess()) {
      const titles = timelineResult.success.items.map((item) => item.title)
      expect(titles).toEqual([
        'chrome — GitHub PR #42',
        'chrome — Figma Redesign',
        'Code — monitoring.tsx',
      ])
    }

    addon.deactivate()
    vi.useRealTimers()
  })

  it('captures window switches immediately via OS event-driven watcher without polling', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 10, 30, 14, 0, 0))

    let onRuntimeStateChanged: ((state: string) => void) | null = null
    let registeredOptions: AddonSettingsRegisterOptions | null = null
    let emitWindowEvent: ((snapshot: ActiveWindowSnapshot) => void) | null =
      null

    const mockContext = {
      core: {
        runtime: {
          onStateChanged: vi.fn((cb: (state: string) => void) => {
            onRuntimeStateChanged = cb
            return () => {}
          }),
        },
        workspaces: {
          list: vi.fn(async () => Either.success([])),
        },
      },
      contributions: {
        settings: {
          register: vi.fn(
            (
              _provider: AddonSettingsSchemaProvider,
              options?: AddonSettingsRegisterOptions,
            ) => {
              registeredOptions = options ?? null
            },
          ),
        },
      },
      host: {
        events: {
          on: vi.fn(() => () => {}),
        },
        vault: {
          getSettings: vi.fn(async () =>
            Either.success({ revision: 1, values: {} }),
          ),
        },
      },
    } as unknown as AddonContext

    const pollSpy = vi.fn(async () => Either.success(null))
    const mockReader: IActiveWindowReader = { readActiveWindow: pollSpy }
    const fakeWatcher: IActiveWindowEventWatcher = {
      isSupported: () => true,
      start: (cb) => {
        emitWindowEvent = cb
        return () => {
          emitWindowEvent = null
        }
      },
    }

    const addon = new WindowWatcherAddon(mockReader, 10_000, fakeWatcher)
    addon.activate(mockContext)
    onRuntimeStateChanged!('ready')

    emitWindowEvent!({ appName: 'Code', windowTitle: 'metric' })
    await vi.advanceTimersByTimeAsync(45_000)

    emitWindowEvent!({ appName: 'chrome', windowTitle: 'Docs' })
    await vi.advanceTimersByTimeAsync(30_000)

    expect(pollSpy).not.toHaveBeenCalled()

    const timelineResult =
      await registeredOptions!.observerTimelineProvider!({
        scope: { kind: 'workspace', workspaceId: 'ws-1' },
        date: '2026-11-30',
      })

    expect(timelineResult.isSuccess()).toBe(true)
    if (timelineResult.isSuccess()) {
      expect(timelineResult.success.items.map((item) => item.title)).toEqual([
        'Code — metric',
        'chrome — Docs',
      ])
    }

    addon.deactivate()
    vi.useRealTimers()
  })
})
