import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'

import type { ActiveWindowSnapshot } from './window-reader'

export interface IActiveWindowEventWatcher {
  isSupported(): boolean
  start(
    onWindowChanged: (snapshot: ActiveWindowSnapshot) => void,
    onFallbackNeeded?: () => void,
  ): () => void
}

const WIN32_EVENT_HOOK_SCRIPT = [
  'Add-Type -AssemblyName System.Windows.Forms',
  'Add-Type @"',
  'using System;',
  'using System.Diagnostics;',
  'using System.Runtime.InteropServices;',
  'using System.Text;',
  'public static class RastroWinEventHook {',
  '  public delegate void WinEventDelegate(IntPtr hWinEventHook, uint eventType, IntPtr hwnd, int idObject, int idChild, uint dwEventThread, uint dwmsEventTime);',
  '  [DllImport("user32.dll")] public static extern IntPtr SetWinEventHook(uint eventMin, uint eventMax, IntPtr hmodWinEventProc, WinEventDelegate lpfnWinEventProc, uint idProcess, uint idThread, uint dwFlags);',
  '  [DllImport("user32.dll")] public static extern bool UnhookWinEvent(IntPtr hWinEventHook);',
  '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);',
  '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);',
  '  private static string lastKey = "";',
  '  private static WinEventDelegate procDelegate;',
  '  public static void EmitForeground() {',
  '    IntPtr hwnd = GetForegroundWindow();',
  '    if (hwnd == IntPtr.Zero) return;',
  '    StringBuilder sb = new StringBuilder(512);',
  '    GetWindowText(hwnd, sb, sb.Capacity);',
  '    uint pid = 0;',
  '    GetWindowThreadProcessId(hwnd, out pid);',
  '    string app = "";',
  '    string exe = "";',
  '    try {',
  '      Process p = Process.GetProcessById((int)pid);',
  '      app = p.ProcessName ?? "";',
  '      try { exe = p.MainModule != null ? (p.MainModule.FileName ?? "") : ""; } catch {}',
  '    } catch {}',
  '    string title = sb.ToString().Replace("\\t", " ").Replace("\\r", " ").Replace("\\n", " ");',
  '    string key = app + "\\t" + title + "\\t" + pid;',
  '    if (key == lastKey) return;',
  '    lastKey = key;',
  '    Console.WriteLine(app + "\\t" + title + "\\t" + pid + "\\t" + exe);',
  '    Console.Out.Flush();',
  '  }',
  '  public static IntPtr Install(uint eventType) {',
  '    if (procDelegate == null) {',
  '      procDelegate = new WinEventDelegate((hook, evt, hwnd, idObj, idChild, thread, time) => {',
  '        if (evt == 0x800C && hwnd != GetForegroundWindow()) return;',
  '        EmitForeground();',
  '      });',
  '    }',
  '    return SetWinEventHook(eventType, eventType, IntPtr.Zero, procDelegate, 0, 0, 0);',
  '  }',
  '}',
  '"@',
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  '[RastroWinEventHook]::EmitForeground()',
  '$h1 = [RastroWinEventHook]::Install(0x0003)',
  '$h2 = [RastroWinEventHook]::Install(0x800C)',
  'try { [System.Windows.Forms.Application]::Run() } finally {',
  '  if ($h1 -ne [IntPtr]::Zero) { [void][RastroWinEventHook]::UnhookWinEvent($h1) }',
  '  if ($h2 -ne [IntPtr]::Zero) { [void][RastroWinEventHook]::UnhookWinEvent($h2) }',
  '}',
].join('\n')

export function parseWinEventLine(rawLine: string): ActiveWindowSnapshot | null {
  const trimmed = rawLine.trim()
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
    ...(processId !== undefined ? { processId } : {}),
    ...(executablePath !== undefined ? { executablePath } : {}),
  }
}

export class Win32WindowEventWatcher implements IActiveWindowEventWatcher {
  constructor(private readonly platform: NodeJS.Platform = process.platform) {}

  isSupported(): boolean {
    return this.platform === 'win32'
  }

  start(
    onWindowChanged: (snapshot: ActiveWindowSnapshot) => void,
    onFallbackNeeded?: () => void,
  ): () => void {
    if (!this.isSupported()) {
      onFallbackNeeded?.()
      return () => {}
    }

    let child: ChildProcessWithoutNullStreams | null = null
    let stopped = false
    let buffer = ''

    try {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', WIN32_EVENT_HOOK_SCRIPT],
        { windowsHide: true },
      )
    } catch {
      onFallbackNeeded?.()
      return () => {}
    }

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''

      for (const line of lines) {
        const parsed = parseWinEventLine(line)
        if (parsed !== null) {
          onWindowChanged(parsed)
        }
      }
    })

    child.on('error', () => {
      if (!stopped) {
        onFallbackNeeded?.()
      }
    })

    child.on('exit', () => {
      if (!stopped) {
        onFallbackNeeded?.()
      }
    })

    return () => {
      stopped = true
      if (child !== null && !child.killed) {
        child.kill()
      }
      child = null
    }
  }
}
