; Begin Again Cafe – PC installer (NSIS). Built by installer/build.sh.
Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"

!ifndef VERSION
  !define VERSION "0.0.0"
!endif
!define APPNAME "BAC Cafe Server"
!define COMPANY "Begin Again Cafe"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\BACCafeServer"
!define DATADIR "$COMMONPROGRAMDATA\BAC Cafe"

Name "${APPNAME}"
OutFile "build\BAC-Setup-${VERSION}.exe"
InstallDir "$PROGRAMFILES64\BAC Cafe Server"
InstallDirRegKey HKLM "${UNINSTKEY}" "InstallLocation"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
BrandingText "${COMPANY}"

!define MUI_ICON "bac.ico"
!define MUI_UNICON "bac.ico"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Begin Again Cafe – Server Setup"
!define MUI_WELCOMEPAGE_TEXT "This installs the cafe's ordering and points server on this PC.$\r$\n$\r$\nEverything is stored on this computer only – no internet or cloud needed.$\r$\n$\r$\nCustomer points, orders and settings are kept in:$\r$\n${DATADIR}$\r$\n$\r$\nClick Next to continue."
!define MUI_FINISHPAGE_RUN "$INSTDIR\BAC Server.cmd"
!define MUI_FINISHPAGE_RUN_TEXT "Start the BAC server now"
!define MUI_FINISHPAGE_SHOWREADME "http://localhost:3000/"
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Open the BAC home page (wait a few seconds after starting)"
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
Page custom StartupPage StartupPageLeave
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${APPNAME}"
VIAddVersionKey "CompanyName" "${COMPANY}"
VIAddVersionKey "FileDescription" "${APPNAME} Setup"
VIAddVersionKey "LegalCopyright" "Begin Again Cafe"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

; ---------- "start with Windows" option page ----------
!include "nsDialogs.nsh"
Var AutoStartCheckbox
Var AutoStart

Function StartupPage
  !insertmacro MUI_HEADER_TEXT "Options" "Choose how the server starts."
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateCheckbox} 0 10u 100% 12u "Start the BAC server automatically when Windows starts (recommended)"
  Pop $AutoStartCheckbox
  ${NSD_Check} $AutoStartCheckbox
  ${NSD_CreateLabel} 0 34u 100% 40u "The server must be running for phones to order and for the points app to work. Its window can be minimised, but don't close it while the cafe is open."
  Pop $0
  nsDialogs::Show
FunctionEnd

Function StartupPageLeave
  ${NSD_GetState} $AutoStartCheckbox $AutoStart
FunctionEnd

; ---------- stop a running server ----------
!macro StopServerBody
  nsExec::Exec `powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-Process node -ErrorAction SilentlyContinue | Where-Object { $$_.Path -like '*BAC Cafe Server*' } | Stop-Process -Force"`
  nsExec::Exec 'taskkill /F /T /FI "WINDOWTITLE eq BAC Cafe Server*"'
  nsExec::Exec 'taskkill /F /T /FI "WINDOWTITLE eq BAC Card Reader*"'
  Sleep 800
!macroend
Function StopServer
  !insertmacro StopServerBody
FunctionEnd
Function un.StopServer
  !insertmacro StopServerBody
FunctionEnd

; ---------- install ----------
Section "Install"
  SetShellVarContext all

  ; Stop a running server so files can be replaced (data is untouched).
  Call StopServer

  SetOutPath "$INSTDIR"
  RMDir /r "$INSTDIR\app"
  File "BAC Server.cmd"
  File "nfc-reader.ps1"
  File "bac.ico"
  SetOutPath "$INSTDIR\runtime"
  File "build\runtime\node.exe"
  File "build\runtime\LICENSE"
  SetOutPath "$INSTDIR\app"
  File /r "build\app\*.*"

  ; Data folder that normal (non-admin) Windows users can write to.
  CreateDirectory "${DATADIR}\data"
  nsExec::Exec 'icacls "${DATADIR}" /grant *S-1-5-32-545:(OI)(CI)M /T /Q'

  ; Allow phones on the Wi-Fi / hotspot to reach the server (port 3000 only).
  nsExec::Exec 'netsh advfirewall firewall delete rule name="BAC Cafe Server"'
  nsExec::Exec 'netsh advfirewall firewall add rule name="BAC Cafe Server" dir=in action=allow protocol=TCP localport=3000 program="$INSTDIR\runtime\node.exe" profile=any enable=yes'

  ; Shortcuts
  CreateDirectory "$SMPROGRAMS\BAC Cafe"
  CreateShortcut "$SMPROGRAMS\BAC Cafe\BAC Server.lnk" "$INSTDIR\BAC Server.cmd" "" "$INSTDIR\bac.ico" 0 SW_SHOWMINIMIZED
  WriteINIStr "$SMPROGRAMS\BAC Cafe\Open BAC (home page).url" "InternetShortcut" "URL" "http://localhost:3000/"
  WriteINIStr "$SMPROGRAMS\BAC Cafe\Open BAC (home page).url" "InternetShortcut" "IconFile" "$INSTDIR\bac.ico"
  WriteINIStr "$SMPROGRAMS\BAC Cafe\Open BAC (home page).url" "InternetShortcut" "IconIndex" "0"
  CreateShortcut "$SMPROGRAMS\BAC Cafe\BAC Card Reader (restart).lnk" "powershell.exe" '-NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\nfc-reader.ps1"' "$INSTDIR\bac.ico" 0
  CreateShortcut "$SMPROGRAMS\BAC Cafe\Data and backups folder.lnk" "${DATADIR}\data"
  CreateShortcut "$SMPROGRAMS\BAC Cafe\Uninstall.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\BAC Server.lnk" "$INSTDIR\BAC Server.cmd" "" "$INSTDIR\bac.ico" 0 SW_SHOWMINIMIZED

  Delete "$SMSTARTUP\BAC Server.lnk"
  ${If} $AutoStart == ${BST_CHECKED}
    CreateShortcut "$SMSTARTUP\BAC Server.lnk" "$INSTDIR\BAC Server.cmd" "" "$INSTDIR\bac.ico" 0 SW_SHOWMINIMIZED
  ${EndIf}

  ; Uninstaller + Add/Remove Programs entry
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKLM "${UNINSTKEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKLM "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNINSTKEY}" "Publisher" "${COMPANY}"
  WriteRegStr HKLM "${UNINSTKEY}" "DisplayIcon" "$INSTDIR\bac.ico"
  WriteRegStr HKLM "${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINSTKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKLM "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINSTKEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  WriteRegDWORD HKLM "${UNINSTKEY}" "EstimatedSize" $0
SectionEnd

; ---------- uninstall (keeps customer data) ----------
Section "Uninstall"
  SetShellVarContext all
  Call un.StopServer
  nsExec::Exec 'netsh advfirewall firewall delete rule name="BAC Cafe Server"'
  Delete "$SMSTARTUP\BAC Server.lnk"
  Delete "$DESKTOP\BAC Server.lnk"
  RMDir /r "$SMPROGRAMS\BAC Cafe"
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\runtime"
  Delete "$INSTDIR\BAC Server.cmd"
  Delete "$INSTDIR\nfc-reader.ps1"
  Delete "$INSTDIR\bac.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKLM "${UNINSTKEY}"
  MessageBox MB_ICONINFORMATION "BAC Cafe Server was removed.$\r$\n$\r$\nCustomer points, orders and backups were KEPT in:$\r$\n${DATADIR}$\r$\n$\r$\nDelete that folder yourself only if you are sure you don't need the data."
SectionEnd
