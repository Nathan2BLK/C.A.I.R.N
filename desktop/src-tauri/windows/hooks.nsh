; Cairn installer hooks (Tauri NSIS template). The app's resources sit next to it in $INSTDIR
; (cairn\ and node\).
;
; Uninstall (not an update): before the files go, ask the app to stop Cairn, turn sign-in start
; off and remove the `cairn` terminal command (its PATH entry included). Your Cairn home
; (%USERPROFILE%\.cairn) and your brains are kept.
; Each nsExec result is popped back so the stack stays as the template left it.

!macro NSIS_HOOK_PREINSTALL
  ; An update or a reinstall over a running Cairn: stop its engine so its files can be replaced.
  ${If} ${FileExists} "$INSTDIR\node\node.exe"
  ${AndIf} ${FileExists} "$INSTDIR\cairn\cli\bin\cairn.mjs"
    Push $R9
    nsExec::Exec '"$INSTDIR\node\node.exe" "$INSTDIR\cairn\cli\bin\cairn.mjs" service stop'
    Pop $R9
    Pop $R9
  ${EndIf}
  ; Then every other program still running from the install folder: the bundled node.exe also runs
  ; Cairn's MCP server, hooks and status line for Claude Code, Copilot and Kiro, and a hub the tray app
  ; may have restarted. Windows refuses to replace a running node.exe ("Error opening file for
  ; writing"). The folder goes through an environment variable, never inside the command text, and
  ; only processes whose program is inside it are stopped (up to 10 s). Your AI tools start Cairn's
  ; MCP server again on their next request. What it stopped is written to %TEMP%\cairn-install-stop.log.
  ${If} ${FileExists} "$INSTDIR\*.*"
    Push $R9
    System::Call 'Kernel32::SetEnvironmentVariable(t "CAIRN_INSTALL_DIR", t "$INSTDIR")i.R9'
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "& { $$d = [IO.Path]::GetFullPath($$env:CAIRN_INSTALL_DIR).TrimEnd('\') + '\'; 'folder: ' + $$d; for ($$i = 0; $$i -lt 20; $$i++) { $$left = @(Get-CimInstance Win32_Process | Where-Object { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$d, [StringComparison]::OrdinalIgnoreCase) -and $$_.ProcessId -ne $$PID }); if ($$left.Count -eq 0) { 'none left'; break }; $$left | ForEach-Object { 'stop ' + $$_.ProcessId + ' ' + $$_.ExecutablePath; Stop-Process -Id $$_.ProcessId -Force -ErrorAction Continue }; Start-Sleep -Milliseconds 500 } } *> (Join-Path $$env:TEMP 'cairn-install-stop.log')"`
    Pop $R9
    Pop $R9
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
  ${AndIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    Push $R9
    nsExec::Exec '"$INSTDIR\${MAINBINARYNAME}.exe" --uninstall-cleanup'
    Pop $R9
    Pop $R9
  ${EndIf}
!macroend
