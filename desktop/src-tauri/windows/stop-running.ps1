# Run by the installer (windows/hooks.nsh, NSIS_HOOK_PREINSTALL) before it replaces Cairn's files:
# stops every program still running from the install folder. The bundled node.exe also runs Cairn's
# MCP server, hooks and status line for Claude Code, Copilot and Kiro, and Windows refuses to replace
# a running program ("Error opening file for writing: ...\node\node.exe"). Only processes whose
# program file is inside -Folder are stopped; it waits up to 10 seconds for them to go. What it did is
# written to %TEMP%\cairn-install-stop.log.
param([Parameter(Mandatory = $true)][string]$Folder)

$log = Join-Path $env:TEMP 'cairn-install-stop.log'
function Say([string]$line) { Add-Content -Path $log -Value ("{0:u} {1}" -f (Get-Date), $line) -Encoding utf8 }

try {
  $dir = [IO.Path]::GetFullPath($Folder).TrimEnd('\') + '\'
  Say "folder: $dir"
  for ($i = 0; $i -lt 20; $i++) {
    $left = @(Get-CimInstance Win32_Process | Where-Object {
      $_.ExecutablePath -and $_.ProcessId -ne $PID -and
      $_.ExecutablePath.StartsWith($dir, [StringComparison]::OrdinalIgnoreCase)
    })
    if ($left.Count -eq 0) { Say 'nothing left running'; exit 0 }
    foreach ($p in $left) {
      Say "stop $($p.ProcessId) $($p.ExecutablePath)"
      Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 500
  }
  Say 'still running after 10 s'
  exit 1
} catch {
  Say "error: $($_.Exception.Message)"
  exit 2
}
