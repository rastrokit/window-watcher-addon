import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { AppError, Either } from '@rastrokit/sdk'

const execFileAsync = promisify(execFile)

export interface ActiveWindowSnapshot {
  readonly appName: string
  readonly windowTitle: string
}

export interface IActiveWindowReader {
  readActiveWindow(): Promise<Either<AppError, ActiveWindowSnapshot | null>>
}

const WINDOWS_SCRIPT = [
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
  'Write-Output "$app`t$($sb.ToString())"',
].join('\n')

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
 */
export class OsActiveWindowReader implements IActiveWindowReader {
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

  private async readWindows(): Promise<
    Either<AppError, ActiveWindowSnapshot | null>
  > {
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT],
        { timeout: 3000, windowsHide: true },
      )
      return Either.success(parseTabSeparatedWindow(stdout))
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
      const pid = pidRaw.trim()
      let appName = 'unknown-app'
      if (pid.length > 0) {
        const { stdout: commRaw } = await execFileAsync(
          'ps',
          ['-p', pid, '-o', 'comm='],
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
