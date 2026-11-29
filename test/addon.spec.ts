import {
  type AddonContext,
  type AddonSettingsRegisterOptions,
  type AddonSettingsSchemaProvider,
  Either,
} from '@rastrokit/sdk'
import { describe, expect, it, vi } from 'vitest'

import { WindowWatcherAddon } from '../src/index'
import type { IActiveWindowReader } from '../src/window-reader'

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
})
