Bazaar 0.5.8 - targeted PostgreSQL ownership repair

This patch is based on the uploaded Bazaar 0.5.7 project archive.

Files to copy into the project, preserving paths:
- package.json
- package-lock.json
- build/installer.nsh
- scripts/repair-bazaar-db-ownership.ps1

Behavior:
- Adds the repair script to electron-builder extraResources.
- Runs the repair script on first installs and upgrades.
- Uses the PostgreSQL administrator password already saved by Bazaar setup at:
  %ProgramData%\Bazaar\postgres-password.txt
- Changes ownership of only public.store_settings to bazaar_app.
- Does not alter other tables, sequences, functions, or application data.
- Fails closed if the PostgreSQL service, saved admin credential, role, or database cannot be verified.

Test mode:
The PowerShell script accepts -DatabaseName, so it can be tested against an isolated database:
  powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\repair-bazaar-db-ownership.ps1 -DatabaseName BazaarTest055

The installer invokes it without parameters, which targets BazaarKolchiBelMa3qoul.

Important:
The repair requires Bazaar's saved PostgreSQL administrator credential. It does not guess passwords or modify PostgreSQL authentication. If an existing installation lacks that saved credential, the installer stops safely rather than silently leaving migration 030 broken.

After applying the patch:
1. npm ci (only if package-lock/package.json were updated)
2. npm run check
3. npm test
4. npm run dist:win
5. Inspect the installer resources to confirm repair-bazaar-db-ownership.ps1 is present.
6. Test the script against BazaarTest055 before installing the build on the production database.
