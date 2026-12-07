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
   ; Check Tailscale using the same detection logic as the installer helper.
  DetailPrint "Checking whether Tailscale is installed..."

  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\install-tailscale-after-consent.ps1" -CheckOnly'
  Pop $0

  ${if} $0 == 0
    DetailPrint "Tailscale is already installed. Skipping installation prompt."
  ${else}
    ${if} $0 == 2
      DetailPrint "Tailscale is not installed."

      MessageBox MB_YESNO|MB_ICONQUESTION \
        "Tailscale is needed for secure remote connection between the shop computer and Android devices.$\r$\n$\r$\nWould you like Bazaar to install Tailscale now?$\r$\n$\r$\nYou will sign in to Tailscale yourself. Bazaar will not request or store your Tailscale password." \
        IDYES tailscale_install IDNO tailscale_skip

      tailscale_install:
        DetailPrint "Installing Tailscale after owner consent..."

        nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\install-tailscale-after-consent.ps1"'
        Pop $0

        ${if} $0 != 0
          DetailPrint "WARNING: Optional Tailscale installation failed."
          DetailPrint "Exit code: $0"
          MessageBox MB_ICONEXCLAMATION|MB_OK "Tailscale could not be installed automatically.$\r$\nBazaar installation will continue normally.$\r$\nYou can install Tailscale later from its official website."
        ${else}
          DetailPrint "Tailscale installation completed."
          MessageBox MB_ICONINFORMATION|MB_OK "Tailscale was installed.$\r$\nPlease open the Tailscale application and sign in to connect this computer to your network."
        ${endIf}

        Goto tailscale_done

      tailscale_skip:
        DetailPrint "Owner declined optional Tailscale installation."
        Goto tailscale_done

    ${else}
      DetailPrint "WARNING: Could not determine whether Tailscale is installed."
      DetailPrint "Exit code: $0"
      MessageBox MB_ICONEXCLAMATION|MB_OK "Bazaar could not check the Tailscale installation.$\r$\nBazaar installation will continue. You can install Tailscale later."
    ${endIf}
  ${endIf}

  tailscale_done:
!macroend
