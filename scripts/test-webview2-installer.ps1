#requires -Version 7.2
# Compile a silent harness around the production NSIS hook. No real installer,
# WebView2 process, registry writes, application data or network are involved.
param([string]$MakeNsis = "$env:LOCALAPPDATA\tauri\NSIS\makensis.exe")
$ErrorActionPreference = 'Stop'
$hook = (Resolve-Path "$PSScriptRoot/../src-tauri/installer/webview2.nsh").Path
$temp = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) "nm-nsis-$([guid]::NewGuid())")

function Build-Fixture([string]$Name, [string]$Body) {
    $file = Join-Path $temp "$Name.nsi"
    @"
Unicode true
RequestExecutionLevel user
SilentInstall silent
OutFile "$Name.exe"
!include "LogicLib.nsh"
!include "x64.nsh"
$Body
"@ | Set-Content -LiteralPath $file -Encoding utf8BOM
    & $MakeNsis /V2 $file
    if ($LASTEXITCODE) { throw "Could not compile $Name" }
}

Build-Fixture 'fixture' @'
Section
  ReadEnvStr $0 "NM_TEST_INI"
  FileOpen $1 "$0.trace" a
  FileSeek $1 0 END
  ${If} $EXEFILE == "nm-webview-check.exe"
    FileWrite $1 "P"
    ReadINIStr $2 "$0" "test" "probe"
  ${ElseIf} $EXEFILE == "nm-webview-setup.exe"
    FileWrite $1 "R"
    ReadINIStr $2 "$0" "test" "setup"
    ReadINIStr $3 "$0" "test" "after"
    WriteINIStr "$0" "test" "probe" "$3"
  ${Else}
    StrCpy $2 99
  ${EndIf}
  FileClose $1
  SetErrorLevel $2
SectionEnd
'@

$body = @'
Var UpdateMode
Var PassiveMode
!define INSTALLWEBVIEW2MODE "embedBootstrapper"
!define MAINBINARYSRCPATH "fixture.exe"
!define WEBVIEW2BOOTSTRAPPERPATH "fixture.exe"
!define WEBVIEW2APPGUID "unused"
!define LANG_ENGLISH 1033
!define LANG_SIMPCHINESE 2052
LangString installingWebview2 ${LANG_ENGLISH} "Mock setup"
!include "__HOOK__"
Section
  StrCpy $UpdateMode 1
  StrCpy $PassiveMode 1
  !insertmacro NSIS_HOOK_PREINSTALL
  SetErrorLevel 0
SectionEnd
'@
Build-Fixture 'check' $body.Replace('__HOOK__',$hook)

function Confirm-Sequence([int]$Probe, [int]$Setup, [int]$After, [string]$Trace, [int]$Expected) {
    $ini = Join-Path $temp "$Probe-$Setup-$After.ini"
    @('[test]',"probe=$Probe","setup=$Setup","after=$After") | Set-Content -LiteralPath $ini -Encoding ascii
    $start = [Diagnostics.ProcessStartInfo]::new((Join-Path $temp 'check.exe'), '/S')
    $start.UseShellExecute = $false
    $start.WindowStyle = 'Hidden'
    $start.Environment['NM_TEST_INI'] = $ini
    $process = [Diagnostics.Process]::Start($start)
    if (!$process.WaitForExit(15000)) { throw "Timed out in $ini" }
    $actual = Get-Content -LiteralPath "$ini.trace" -Raw
    if ($actual -cne $Trace -or $process.ExitCode -ne $Expected) {
        throw "Unexpected sequence $actual or exit $($process.ExitCode) in $ini"
    }
    [pscustomobject]@{ probe=$Probe; setup=$Setup; after=$After; sequence=$actual; exit=$process.ExitCode }
}

# P = probe, R = repair. Never infer readiness from a setup return code.
Confirm-Sequence 0  0  0  P   0
Confirm-Sequence 10 0  0  P   0
Confirm-Sequence 21 0  0  P   4
Confirm-Sequence 99 0  0  P   4
Confirm-Sequence 20 0  20 PRP 4
Confirm-Sequence 20 17 20 PRP 4
Confirm-Sequence 20 0  0  PRP 0
Confirm-Sequence 20 17 10 PRP 0
