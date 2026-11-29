import { describe, expect, it } from 'vitest'

import {
  isAppIgnored,
  matchWindowRule,
  parseIgnoredAppsCsv,
  type WindowRuleSetting,
} from '../src/rules'

describe('window-watcher rules', () => {
  it('filters ignored apps case-insensitively', () => {
    const ignored = parseIgnoredAppsCsv('WhatsApp, spotify , 1password')
    expect(isAppIgnored('WhatsApp.exe', ignored)).toBe(true)
    expect(isAppIgnored('Code', ignored)).toBe(false)
  })

  it('matches first enabled rule by appPattern and titlePattern', () => {
    const rules: WindowRuleSetting[] = [
      {
        name: 'Disabled rule',
        enabled: false,
        appPattern: 'Code',
        destination: {
          workspaceId: 'ws-1',
          connectionInstanceId: 'conn-1',
          taskId: '999',
        },
      },
      {
        name: 'Jira issue in branch/title',
        enabled: true,
        appPattern: 'Code',
        titlePattern: 'PROJ-\\d+',
        destination: {
          workspaceId: 'ws-1',
          connectionInstanceId: 'conn-1',
          taskId: 'PROJ-123',
        },
      },
    ]

    const matched = matchWindowRule('Code', 'PROJ-123 - feature', rules)
    expect(matched?.name).toBe('Jira issue in branch/title')
    expect(matchWindowRule('Chrome', 'PROJ-123 - feature', rules)).toBeNull()
  })
})
