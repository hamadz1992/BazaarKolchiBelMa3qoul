!macro customInstall
  ${ifNot} ${isUpdated}

    SetDetailsView show

    DetailPrint "=========================================="
    DetailPrint "Bazaar Database Setup"
    DetailPrint "Checking local PostgreSQL installation..."
    DetailPrint "=========================================="

    nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\bazaar-postgres-setup.ps1"'
    Pop $0

    ${if} $0 != 0
      DetailPrint "ERROR: PostgreSQL database setup failed."
      DetailPrint "Exit code: $0"
      MessageBox MB_ICONSTOP "Bazaar database setup failed.$\r$\nReview installation details for more information."
      Abort
    ${endIf}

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

  ${endIf}

  ; Run on first installs and upgrades. This repairs only store_settings,
  ; whose owner must match bazaar_app for migration 030 ALTER TABLE.
  DetailPrint "Checking Bazaar store_settings ownership..."
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\repair-bazaar-db-ownership.ps1"'
  Pop $0
  ${if} $0 != 0
    DetailPrint "ERROR: Bazaar database ownership repair failed."
    DetailPrint "Exit code: $0"
    MessageBox MB_ICONSTOP "Bazaar could not prepare the database for this update.$\r$\nYour database was not deleted or reset. Review the installation log and contact support."
    Abort
  ${endIf}
  DetailPrint "Bazaar store_settings ownership is ready."
 !macroend
