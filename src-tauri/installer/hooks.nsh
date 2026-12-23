; Tauri inserts this into its uninstaller (`bundle.windows.nsis.installerHooks`).
;
; "Delete the application data" ends the sign-in too. Its token is in the
; Windows Credential Manager, not in the folders Tauri deletes, and only the
; app knows its name, so the app deletes it (`src/uninstall.rs`). It is closed
; first: a running app could store a renewed token afterwards.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --forget-sign-in'
  ${EndIf}
!macroend
