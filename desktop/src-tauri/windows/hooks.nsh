; Cairn installer hooks (Tauri NSIS template). The app's resources sit next to it in $INSTDIR
; (cairn\ and node\).
;
; Uninstall (not an update): before the files go, ask the app to stop Cairn, turn sign-in start
; off and remove the `cairn` terminal command (its PATH entry included). Your Cairn home
; (%USERPROFILE%\.cairn) and your brains are kept.
; Each nsExec result is popped back so the stack stays as the template left it.

; This folder, fixed when this file is included (inside a macro ${__FILEDIR__} is the installer's).
!define CAIRN_HOOKS_DIR "${__FILEDIR__}"

!macro NSIS_HOOK_PREINSTALL
  ; An update or a reinstall over a running Cairn: stop its engine so its files can be replaced.
  ${If} ${FileExists} "$INSTDIR\node\node.exe"
  ${AndIf} ${FileExists} "$INSTDIR\cairn\cli\bin\cairn.mjs"
    Push $R9
    nsExec::Exec '"$INSTDIR\node\node.exe" "$INSTDIR\cairn\cli\bin\cairn.mjs" service stop'
    Pop $R9
    Pop $R9
  ${EndIf}
  ; Then every other program still running from the install folder (windows/stop-running.ps1): the
  ; bundled node.exe also runs Cairn's MCP server for your AI tools, and Windows refuses to replace a
  ; running node.exe ("Error opening file for writing"). Your AI tools start the MCP server again on
  ; their next request. Windows paths cannot contain a double quote, so "$INSTDIR" stays one argument.
  ${If} ${FileExists} "$INSTDIR\*.*"
    InitPluginsDir
    File "/oname=$PLUGINSDIR\cairn-stop-running.ps1" "${CAIRN_HOOKS_DIR}\stop-running.ps1"
    Push $R9
    Push $R8
    nsExec::Exec '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\cairn-stop-running.ps1" -Folder "$INSTDIR"'
    Pop $R9
    ; One line per run next to the script's own log, so a failed update can be explained.
    FileOpen $R8 "$INSTDIR\cairn-install-hook.log" a
    FileSeek $R8 0 END
    FileWrite $R8 "pre-install: stop-running.ps1 in $INSTDIR returned $R9$\r$\n"
    FileClose $R8
    Pop $R8
    Pop $R9
  ${Else}
    Push $R8
    FileOpen $R8 "$INSTDIR\cairn-install-hook.log" a
    FileSeek $R8 0 END
    FileWrite $R8 "pre-install: nothing in $INSTDIR yet$\r$\n"
    FileClose $R8
    Pop $R8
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
