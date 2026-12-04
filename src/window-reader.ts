import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { AppError, Either } from '@rastrokit/sdk'

const execFileAsync = promisify(execFile)

export interface ActiveWindowSnapshot {
  readonly appName: string
  readonly windowTitle: string
  readonly processId?: number
  readonly executablePath?: string
  readonly iconDataUrl?: string
}

export interface IActiveWindowReader {
  readActiveWindow(): Promise<Either<AppError, ActiveWindowSnapshot | null>>
  resolveIconForExecutable?(executablePath: string): Promise<string | null>
}

const WINDOWS_READ_SCRIPT = [
  'Add-Type @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'using System.Text;',
  'public static class RastroWin32 {',
  '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);',
  '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);',
  '}',
  '"@',
  '$hwnd = [RastroWin32]::GetForegroundWindow()',
  'if ($hwnd -eq [IntPtr]::Zero) { exit 0 }',
  '$sb = New-Object System.Text.StringBuilder 512',
  '[void][RastroWin32]::GetWindowText($hwnd, $sb, $sb.Capacity)',
  '$pidOut = [uint32]0',
  '[void][RastroWin32]::GetWindowThreadProcessId($hwnd, [ref]$pidOut)',
  '$proc = Get-Process -Id $pidOut -ErrorAction SilentlyContinue',
  '$app = if ($proc) { $proc.ProcessName } else { "" }',
  '$exe = ""',
  'if ($proc) { try { $exe = $proc.Path } catch {} }',
  'Write-Output "$app`t$($sb.ToString())`t$pidOut`t$exe"',
].join('\n')

function buildWindowsIconScript(exePath: string): string {
  const escaped = exePath.replace(/'/g, "''")
  return [
    'Add-Type -AssemblyName System.Drawing',
    `$icon = [System.Drawing.Icon]::ExtractAssociatedIcon('${escaped}')`,
    'if ($null -eq $icon) { exit 0 }',
    '$bmp = $icon.ToBitmap()',
    '$ms = New-Object System.IO.MemoryStream',
    '$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)',
    '$b64 = [Convert]::ToBase64String($ms.ToArray())',
    '$ms.Dispose()',
    '$bmp.Dispose()',
    '$icon.Dispose()',
    'Write-Output "data:image/png;base64,$b64"',
  ].join('\n')
}

function parseWindowsOutput(raw: string): ActiveWindowSnapshot | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null

  const parts = trimmed.split('\t')
  const appName = (parts[0] ?? '').trim()
  const windowTitle = (parts[1] ?? '').trim()
  const pidRaw = (parts[2] ?? '').trim()
  const exeRaw = (parts[3] ?? '').trim()

  if (appName.length === 0 && windowTitle.length === 0) return null

  const parsedPid = Number(pidRaw)
  const processId =
    Number.isInteger(parsedPid) && parsedPid > 0 ? parsedPid : undefined
  const executablePath = exeRaw.length > 0 ? exeRaw : undefined

  return {
    appName,
    windowTitle,
    processId,
    executablePath,
  }
}

function parseTabSeparatedWindow(raw: string): ActiveWindowSnapshot | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null

  const tabIndex = trimmed.indexOf('\t')
  if (tabIndex < 0) {
    return {
      appName: trimmed,
      windowTitle: '',
    }
  }

  const appName = trimmed.slice(0, tabIndex).trim()
  const windowTitle = trimmed.slice(tabIndex + 1).trim()
  if (appName.length === 0 && windowTitle.length === 0) return null

  return { appName, windowTitle }
}

/**
 * Cross-platform active window reader using OS-native CLI tools without ABI-coupled C++ bindings.
 * Extracts and caches app icons as Base64 data URLs per executable path.
 */
export class OsActiveWindowReader implements IActiveWindowReader {
  private readonly iconCache = new Map<string, string | null>()

  constructor(private readonly platform: NodeJS.Platform) {}

  async readActiveWindow(): Promise<
    Either<AppError, ActiveWindowSnapshot | null>
  > {
    if (this.platform === 'win32') {
      return this.readWindows()
    }

    if (this.platform === 'darwin') {
      return this.readMacOS()
    }

    if (this.platform === 'linux') {
      return this.readLinux()
    }

    return Either.failure(
      AppError.ValidationError(`UNSUPPORTED_PLATFORM:${this.platform}`),
    )
  }

  async resolveIconForExecutable(executablePath: string): Promise<string | null> {
    if (this.platform !== 'win32') return null
    if (executablePath.trim().length === 0) return null
    return this.resolveWindowsIcon(executablePath)
  }

  private async readWindows(): Promise<
    Either<AppError, ActiveWindowSnapshot | null>
  > {
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_READ_SCRIPT],
        { timeout: 3000, windowsHide: true },
      )
      const parsed = parseWindowsOutput(stdout)
      if (parsed === null) return Either.success(null)

      if (parsed.executablePath === undefined) {
        return Either.success(parsed)
      }

      const iconDataUrl = await this.resolveWindowsIcon(parsed.executablePath)
      if (iconDataUrl === null) {
        return Either.success(parsed)
      }

      return Either.success({
        ...parsed,
        iconDataUrl,
      })
    } catch (error) {
      return Either.failure(
        AppError.Http(
          500,
          error instanceof Error
            ? error.message
            : 'WINDOWS_ACTIVE_WINDOW_READ_FAILED',
        ),
      )
    }
  }

  private async resolveWindowsIcon(exePath: string): Promise<string | null> {
    if (this.iconCache.has(exePath)) {
      const cached = this.iconCache.get(exePath)
      return cached ?? null
    }

    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          buildWindowsIconScript(exePath),
        ],
        { timeout: 3000, windowsHide: true },
      )
      const trimmed = stdout.trim()
      const resolved = trimmed.startsWith('data:image/png;base64,')
        ? trimmed
        : null
      this.iconCache.set(exePath, resolved)
      return resolved
    } catch {
      this.iconCache.set(exePath, null)
      return null
    }
  }

  private async readMacOS(): Promise<
    Either<AppError, ActiveWindowSnapshot | null>
  > {
    const script =
      'tell application "System Events"\n' +
      'set frontApp to name of first application process whose frontmost is true\n' +
      'set winTitle to ""\n' +
      'try\n' +
      'set winTitle to name of front window of application process frontApp\n' +
      'end try\n' +
      'return frontApp & "\t" & winTitle\n' +
      'end tell'

    try {
      const { stdout } = await execFileAsync('osascript', ['-e', script], {
        timeout: 3000,
      })
      return Either.success(parseTabSeparatedWindow(stdout))
    } catch (error) {
      return Either.failure(
        AppError.Http(
          500,
          error instanceof Error
            ? error.message
            : 'MACOS_ACTIVE_WINDOW_READ_FAILED',
        ),
      )
    }
  }

  private async readLinux(): Promise<
    Either<AppError, ActiveWindowSnapshot | null>
  > {
    try {
      const { stdout: windowIdRaw } = await execFileAsync(
        'xdotool',
        ['getactivewindow'],
        { timeout: 2000 },
      )
      const windowId = windowIdRaw.trim()
      if (windowId.length === 0) return Either.success(null)

      const { stdout: titleRaw } = await execFileAsync(
        'xdotool',
        ['getwindowname', windowId],
        { timeout: 2000 },
      )
      const { stdout: pidRaw } = await execFileAsync(
        'xdotool',
        ['getwindowpid', windowId],
        { timeout: 2000 },
      )
      const pidText = pidRaw.trim()
      const parsedPid = Number(pidText)
      const processId =
        Number.isInteger(parsedPid) && parsedPid > 0 ? parsedPid : undefined
      let appName = 'unknown-app'
      if (pidText.length > 0) {
        const { stdout: commRaw } = await execFileAsync(
          'ps',
          ['-p', pidText, '-o', 'comm='],
          { timeout: 2000 },
        )
        const comm = commRaw.trim()
        if (comm.length > 0) {
          appName = comm
        }
      }

      return Either.success({
        appName,
        windowTitle: titleRaw.trim(),
        processId,
      })
    } catch (error) {
      return Either.failure(
        AppError.Http(
          500,
          error instanceof Error
            ? error.message
            : 'LINUX_ACTIVE_WINDOW_READ_FAILED',
        ),
      )
    }
  }
}
