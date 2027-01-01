; The probe is the exact bundled image, run before Tauri's app check and file copy.
; Keep these exit codes in sync with src/webview_runtime.rs.
!macro NM_ProbeWebView
  ClearErrors
  ExecWait '"$PLUGINSDIR\nm-webview-check.exe" --nanomusic-webview2-check' $R8
  IfErrors nm_webview_failed
  StrCmp $R8 0 nm_webview_ready
  StrCmp $R8 10 nm_webview_local
!macroend

!macro NSIS_HOOK_PREINSTALL
  !if "${INSTALLWEBVIEW2MODE}" != "embedBootstrapper"
    !error "NanoMusic requires an embedded WebView2 bootstrapper"
  !endif
  Push $R8
  Push $R9
  InitPluginsDir
  File "/oname=$PLUGINSDIR\nm-webview-check.exe" "${MAINBINARYSRCPATH}"
  !insertmacro NM_ProbeWebView
  ; Do not attempt system repairs on invalid overrides or probe crashes.
  StrCmp $R8 20 0 nm_webview_failed
  ; Tauri already attempted a fresh install for absent registration.
  ; Its WebView2 section skips updates and nonempty (possibly stale) pv.
  ${If} $UpdateMode <> 1
    ${If} ${RunningX64}
      ReadRegStr $R9 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
    ${Else}
      ReadRegStr $R9 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
    ${EndIf}
    ${If} $R9 == ""
      ReadRegStr $R9 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
    ${EndIf}
    StrCmp $R9 "" nm_webview_failed
  ${EndIf}
  DetailPrint "$(installingWebview2)"
  File "/oname=$PLUGINSDIR\nm-webview-setup.exe" "${WEBVIEW2BOOTSTRAPPERPATH}"
  ExecWait '"$PLUGINSDIR\nm-webview-setup.exe" /silent /install' $R9
  DetailPrint "WebView2 setup: $R9"
  !insertmacro NM_ProbeWebView
  nm_webview_failed:
    DetailPrint "NanoMusic WebView2 check failed ($R8)"
    ${If} $PassiveMode <> 1
      ${If} $LANGUAGE == ${LANG_SIMPCHINESE}
        MessageBox MB_OK|MB_ICONSTOP "无法加载 Microsoft Edge WebView2。请检查运行库路径设置，或安装/修复 Evergreen 运行库后重试。$\r$\nhttps://developer.microsoft.com/microsoft-edge/webview2/" /SD IDOK
      ${Else}
        MessageBox MB_OK|MB_ICONSTOP "Cannot load Microsoft Edge WebView2. Check the configured path or install/repair the Evergreen Runtime and retry.$\r$\nhttps://developer.microsoft.com/microsoft-edge/webview2/" /SD IDOK
      ${EndIf}
    ${EndIf}
    SetErrorLevel 4
    Quit
  nm_webview_local:
    DetailPrint "NanoMusic WebView2: verified local runtime"
  nm_webview_ready:
    Delete "$PLUGINSDIR\nm-webview-check.exe"
    Delete "$PLUGINSDIR\nm-webview-setup.exe"
    Pop $R9
    Pop $R8
    ClearErrors
!macroend
