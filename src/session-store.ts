import { type AddonContext, type AddonVaultScope, Either, type AppError } from '@rastrokit/sdk'

export type CapturedSessionStatus = 'pending' | 'converted' | 'dismissed'

export interface CapturedWindowSession {
  readonly itemId: string
  readonly appName: string
  readonly windowTitle: string
  readonly startedAtMs: number
  readonly endedAtMs: number
  readonly durationSeconds: number
  readonly status: CapturedSessionStatus
}

const VAULT_KEY = 'captured_sessions_v1'
const MAX_STORED_SESSIONS = 50

function isRecord(
  value: object | string | number | boolean | null | undefined,
): value is Record<string, object | string | number | boolean | null> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseSession(raw: object | string | number | boolean | null): CapturedWindowSession | null {
  if (!isRecord(raw)) return null

  const itemId = raw['itemId']
  const appName = raw['appName']
  const windowTitle = raw['windowTitle']
  const startedAtMs = raw['startedAtMs']
  const endedAtMs = raw['endedAtMs']
  const durationSeconds = raw['durationSeconds']
  const status = raw['status']

  if (
    typeof itemId !== 'string' ||
    typeof appName !== 'string' ||
    typeof windowTitle !== 'string' ||
    typeof startedAtMs !== 'number' ||
    typeof endedAtMs !== 'number' ||
    typeof durationSeconds !== 'number'
  ) {
    return null
  }

  let validStatus: CapturedSessionStatus = 'pending'
  if (status === 'converted' || status === 'dismissed') {
    validStatus = status
  }

  return {
    itemId,
    appName,
    windowTitle,
    startedAtMs,
    endedAtMs,
    durationSeconds,
    status: validStatus,
  }
}

export class WindowSessionStore {
  async list(
    context: AddonContext,
    scope: AddonVaultScope,
  ): Promise<Either<AppError, CapturedWindowSession[]>> {
    const rawResult = await context.host.vault.get(scope, VAULT_KEY)
    if (rawResult.isFailure()) {
      return rawResult.forwardFailure()
    }

    if (rawResult.success === null) {
      return Either.success([])
    }

    try {
      const parsed = JSON.parse(rawResult.success)
      if (!Array.isArray(parsed)) {
        return Either.success([])
      }

      const sessions: CapturedWindowSession[] = []
      for (const entry of parsed) {
        const session = parseSession(entry)
        if (session !== null) {
          sessions.push(session)
        }
      }
      return Either.success(sessions)
    } catch {
      return Either.success([])
    }
  }

  async save(
    context: AddonContext,
    scope: AddonVaultScope,
    session: CapturedWindowSession,
  ): Promise<Either<AppError, void>> {
    const current = await this.list(context, scope)
    if (current.isFailure()) {
      return current.forwardFailure()
    }

    const filtered = current.success.filter(
      (existing) => existing.itemId !== session.itemId,
    )
    const next = [session, ...filtered].slice(0, MAX_STORED_SESSIONS)
    return context.host.vault.set(scope, VAULT_KEY, JSON.stringify(next))
  }

  async updateStatus(
    context: AddonContext,
    scope: AddonVaultScope,
    itemId: string,
    status: CapturedSessionStatus,
  ): Promise<Either<AppError, CapturedWindowSession | null>> {
    const current = await this.list(context, scope)
    if (current.isFailure()) {
      return current.forwardFailure()
    }

    let updatedTarget: CapturedWindowSession | null = null
    const next = current.success.map((item) => {
      if (item.itemId !== itemId) return item
      updatedTarget = { ...item, status }
      return updatedTarget
    })

    if (updatedTarget === null) {
      return Either.success(null)
    }

    const saved = await context.host.vault.set(
      scope,
      VAULT_KEY,
      JSON.stringify(next),
    )
    if (saved.isFailure()) {
      return saved.forwardFailure()
    }

    return Either.success(updatedTarget)
  }
}
