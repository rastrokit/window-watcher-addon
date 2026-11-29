import type { CoreTaskReference } from '@rastrokit/sdk'

export interface TaskDestinationSetting extends CoreTaskReference {
  readonly activityId?: string
}

export interface WindowRuleSetting {
  readonly name: string
  readonly enabled: boolean
  readonly appPattern?: string
  readonly titlePattern?: string
  readonly destination: TaskDestinationSetting
}

function matchesPattern(value: string, pattern: string | undefined): boolean {
  if (pattern === undefined) return true

  const trimmed = pattern.trim()
  if (trimmed.length === 0) return true

  try {
    const regex = new RegExp(trimmed, 'i')
    return regex.test(value)
  } catch {
    return value.toLowerCase().includes(trimmed.toLowerCase())
  }
}

export function isAppIgnored(
  appName: string,
  ignoredApps: readonly string[],
): boolean {
  const normalizedApp = appName.trim().toLowerCase()
  if (normalizedApp.length === 0) return false

  return ignoredApps.some((ignored) => {
    const token = ignored.trim().toLowerCase()
    if (token.length === 0) return false
    return normalizedApp.includes(token)
  })
}

export function matchWindowRule(
  appName: string,
  windowTitle: string,
  rules: readonly WindowRuleSetting[],
): WindowRuleSetting | null {
  for (const rule of rules) {
    if (!rule.enabled) continue

    const hasAppPattern =
      rule.appPattern !== undefined && rule.appPattern.trim().length > 0
    const hasTitlePattern =
      rule.titlePattern !== undefined && rule.titlePattern.trim().length > 0

    if (!hasAppPattern && !hasTitlePattern) continue

    const appMatched = matchesPattern(appName, rule.appPattern)
    const titleMatched = matchesPattern(windowTitle, rule.titlePattern)

    if (appMatched && titleMatched) {
      return rule
    }
  }

  return null
}

export function parseIgnoredAppsCsv(raw: string): readonly string[] {
  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0)
}
