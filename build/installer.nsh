
!include "LogicLib.nsh"
!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "WinMessages.nsh"


LangString TailscalePageTitle 1025 "مكونات اختيارية"
LangString TailscalePageSubtitle 1025 "اختر المكونات الإضافية التي تريد تثبيتها."
LangString TailscaleCheckboxLabel 1025 "تثبيت Tailscale (اختياري)"
LangString TailscaleDescription 1025 "يسمح بربط هواتف Android بكمبيوتر المحل عبر اتصال آمن. يمكنك تثبيته لاحقاً."

LangString TailscalePageTitle 1033 "Optional components"
LangString TailscalePageSubtitle 1033 "Choose additional components to install."
LangString TailscaleCheckboxLabel 1033 "Install Tailscale (optional)"
LangString TailscaleDescription 1033 "Connect Android devices securely to the shop computer. You can install it later."

!ifndef BUILD_UNINSTALLER
Var TailscaleCheckbox
Var TailscaleInstallSelected

!macro customPageAfterChangeDir
  Page custom TailscalePageCreate TailscalePageLeave
!macroend

Function TailscalePageCreate
  !insertmacro MUI_HEADER_TEXT "$(TailscalePageTitle)" "$(TailscalePageSubtitle)"

  nsDialogs::Create 1018
  Pop $0

  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateCheckbox} 0 0 100% 14u "$(TailscaleCheckboxLabel)"
  Pop $TailscaleCheckbox

  ${NSD_CreateLabel} 0 22u 100% 40u "$(TailscaleDescription)"
  Pop $1

  nsDialogs::Show
FunctionEnd

Function TailscalePageLeave
  ${NSD_GetState} $TailscaleCheckbox $TailscaleInstallSelected
FunctionEnd

!endif

!macro customInstall

  ; Start optional Tailscale installation in the background.
  ${If} $TailscaleInstallSelected == 1
    DetailPrint "Starting optional Tailscale installation in the background..."

    ClearErrors
    Exec '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$INSTDIR\resources\install-tailscale-after-consent.ps1"'

    IfErrors tailscale_launch_failed
    Goto tailscale_launch_done

    tailscale_launch_failed:
      DetailPrint "WARNING: Could not start the Tailscale installer."
      MessageBox MB_ICONEXCLAMATION|MB_OK "Tailscale could not be started. Bazaar installation will continue normally. You can install Tailscale later."

    tailscale_launch_done:
  ${EndIf}

  ${IfNot} ${isUpdated}

    SetDetailsView show

    DetailPrint "=========================================="
    DetailPrint "Bazaar Database Setup"
    DetailPrint "Checking local PostgreSQL installation..."
    DetailPrint "=========================================="

    nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\bazaar-postgres-setup.ps1"'
    Pop $0

    ${If} $0 != 0
      DetailPrint "ERROR: PostgreSQL database setup failed."
      DetailPrint "Exit code: $0"
      MessageBox MB_ICONSTOP "Bazaar database setup failed.$\r$\nReview installation details for more information."
      Abort
    ${EndIf}

    DetailPrint "Database setup completed successfully."

    IfFileExists "$TEMP\bazaar-admin-pin.txt" 0 no_admin_pin

    FileOpen $1 "$TEMP\bazaar-admin-pin.txt" r
    IfErrors no_admin_pin

    FileRead $1 $2
    FileClose $1
    Delete "$TEMP\bazaar-admin-pin.txt"

    DetailPrint "Initial administrator account created."

    MessageBox MB_ICONINFORMATION "Bazaar is ready!$\r$\n$\r$\nUsername: admin$\r$\nInitial password: $2$\r$\nKeep this password safe."

    no_admin_pin:

    DetailPrint "Bazaar installation preparation completed."
    DetailPrint "=========================================="

  ${EndIf}

  ; Preserve database ownership repair.
  DetailPrint "Checking Bazaar store_settings ownership..."

  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\repair-bazaar-db-ownership.ps1"'
  Pop $0

  ${If} $0 != 0
    DetailPrint "ERROR: Bazaar database ownership repair failed."
    DetailPrint "Exit code: $0"
    MessageBox MB_ICONSTOP "Bazaar could not prepare the database for this update.$\r$\nYour database was not deleted or reset. Review the installation log and contact support."
    Abort
  ${EndIf}

  DetailPrint "Bazaar store_settings ownership is ready."

!macroend
