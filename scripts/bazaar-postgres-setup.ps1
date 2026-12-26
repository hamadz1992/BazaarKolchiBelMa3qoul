$ErrorActionPreference = 'Stop'

$base = Join-Path $env:ProgramData 'Bazaar'
$configFile = Join-Path $base 'database.json'
$secretFile = Join-Path $base 'postgres-password.txt'
$database = 'BazaarKolchiBelMa3qoul'
$role = 'bazaar_app'
$adminPinFile = Join-Path $env:TEMP 'bazaar-admin-pin.txt'

function Write-Step([string]$Message) {
    Write-Host "[Bazaar Setup] $Message"
}

function New-RandomSecret([int]$Length = 48) {
    $bytes = New-Object byte[] $Length
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($bytes)
        return [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','A').Replace('/','B')
    }
    finally {
        $rng.Dispose()
    }
}

function Set-PrivateAcl([string]$Path, [switch]$Directory) {
    # The installer is per-machine, but the desktop app runs as the
    # interactive installing user. Grant that exact SID access instead of
    # exposing database credentials to every member of BUILTIN\Users.
    $currentUserSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    if (-not $currentUserSid) {
        throw 'Could not resolve the current Windows account SID for database ACL setup.'
    }

    $acl = Get-Acl -LiteralPath $Path
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($rule in @($acl.Access)) {
        $acl.RemoveAccessRuleAll($rule)
    }

    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        'SYSTEM','FullControl','Allow'))
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        'BUILTIN\Administrators','FullControl','Allow'))

    if ($Directory) {
        $inheritance = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            $currentUserSid,'FullControl',$inheritance,
            [Security.AccessControl.PropagationFlags]::None,
            [Security.AccessControl.AccessControlType]::Allow))
    }
    else {
        # Electron must update database.json when it removes the one-time
        # bootstrap password after the API becomes healthy.
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            $currentUserSid,'Modify','Allow'))
    }

    Set-Acl -LiteralPath $Path -AclObject $acl
}

function Invoke-Psql {
    param(
        [string]$Exe,
        [int]$Port,
        [string]$DatabaseName,
        [string]$Sql
    )

    # Passing SQL via -c can strip quotes from mixed-case PostgreSQL identifiers
    # in Windows PowerShell. A UTF-8 SQL file preserves the exact SQL text.
    $sqlFile = Join-Path $env:TEMP ("bazaar-sql-" + [guid]::NewGuid().ToString('N') + ".sql")
    try {
        [IO.File]::WriteAllText(
            $sqlFile,
            $Sql,
            (New-Object System.Text.UTF8Encoding($false))
        )

        $output = @(& $Exe -X -h 127.0.0.1 -p $Port -U postgres `
            -d $DatabaseName -w -v ON_ERROR_STOP=1 -tA -f $sqlFile 2>&1)

        if ($LASTEXITCODE -ne 0) {
            throw "PostgreSQL command failed: $($output -join ' ')"
        }

        return ($output -join '').Trim()
    }
    finally {
        Remove-Item $sqlFile -Force -ErrorAction SilentlyContinue
    }
}

try {
    New-Item -ItemType Directory -Force -Path $base | Out-Null
    # Lock down the containing directory and any existing secret files
    # before reading them, so legacy permissive file ACLs are removed too.
    Set-PrivateAcl -Path $base -Directory
    if (Test-Path -LiteralPath $configFile) {
        Set-PrivateAcl $configFile
    }
    if (Test-Path -LiteralPath $secretFile) {
        Set-PrivateAcl $secretFile
    }

    Write-Step 'Searching for PostgreSQL service...'

    $services = @(
        Get-CimInstance Win32_Service |
        Where-Object {
            $_.Name -match 'postgres' -or $_.PathName -match '(?i)pg_ctl\.exe'
        }
    )

    if ($services.Count -gt 1) {
        throw 'Multiple PostgreSQL services found. Setup stopped to protect existing databases.'
    }

    $port = 5432
    $pgPassword = $null

    if ($services.Count -eq 1) {
        $svc = $services[0]
        Write-Step "Found PostgreSQL service: $($svc.Name)"

        $exeMatch = [regex]::Match($svc.PathName, '"([^"]*pg_ctl\.exe)"')
        $dataMatch = [regex]::Match($svc.PathName, '(?i)-D\s+"([^"]+)"')

        if (-not $exeMatch.Success -or -not $dataMatch.Success) {
            throw 'Could not safely identify PostgreSQL installation paths.'
        }

        $pgBin = Split-Path $exeMatch.Groups[1].Value -Parent
        $pgData = $dataMatch.Groups[1].Value
        $psql = Join-Path $pgBin 'psql.exe'

        if (-not (Test-Path $psql)) {
            throw "PostgreSQL tools not found: $psql"
        }

        foreach ($file in @(
            (Join-Path $pgData 'postgresql.conf'),
            (Join-Path $pgData 'postgresql.auto.conf')
        )) {
            if (Test-Path $file) {
                $line = Select-String -Path $file -Pattern '^\s*port\s*=\s*(\d+)' |
                    Select-Object -Last 1
                if ($line) {
                    $port = [int]$line.Matches[0].Groups[1].Value
                }
            }
        }

        $service = Get-Service -Name $svc.Name
        if ($service.Status -ne 'Running') {
            Write-Step 'Starting PostgreSQL service...'
            Start-Service $svc.Name
            $service = Get-Service $svc.Name
            $service.WaitForStatus('Running',[TimeSpan]::FromSeconds(60))
        }

        if (-not (Test-Path $secretFile)) {
            throw 'PostgreSQL already exists, but no saved administrator credential is available. No existing settings or passwords were changed.'
        }

        $pgPassword = (Get-Content $secretFile -Raw).Trim()
    }
    else {
        Write-Step 'PostgreSQL not found. Downloading official PostgreSQL 18.6...'

        $installer = Join-Path $env:TEMP 'bazaar-postgresql-18.6.exe'
        $url = 'https://get.enterprisedb.com/postgresql/postgresql-18.6-5-windows-x64.exe'
        $expectedHash = '227e2bc08091b4c2b8338c7d61b11d057f895711480b006f90bfcfcd2410a58a'

        Invoke-WebRequest -Uri $url -OutFile $installer

        if ((Get-FileHash $installer -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expectedHash) {
            throw 'PostgreSQL installer integrity check failed.'
        }

        Write-Step 'Preparing new PostgreSQL installation...'

        $pgPassword = New-RandomSecret
        $pgData = Join-Path $base 'PostgreSQL\data'
        $port = 5433

        $arguments = @(
            '--mode unattended'
            '--unattendedmodeui minimal'
            '--prefix "C:\Program Files\Bazaar\PostgreSQL\18"'
            "--datadir `"$pgData`""
            "--serverport $port"
            '--servicename BazaarPostgreSQL18'
            '--superaccount postgres'
            "--superpassword `"$pgPassword`""
            '--enable-components server,commandlinetools'
        )

        Write-Step 'Installing PostgreSQL...'
        $process = Start-Process -FilePath $installer `
            -ArgumentList ($arguments -join ' ') -Wait -PassThru

        if ($process.ExitCode -ne 0) {
            throw "PostgreSQL installation failed. Exit code: $($process.ExitCode)"
        }

        Set-Content -Path $secretFile -Value $pgPassword -NoNewline -Encoding ASCII
        Set-PrivateAcl $secretFile

        Remove-Item $installer -Force -ErrorAction SilentlyContinue

        $pgBin = 'C:\Program Files\Bazaar\PostgreSQL\18\bin'
        $psql = Join-Path $pgBin 'psql.exe'

        $service = Get-Service -Name 'BazaarPostgreSQL18'
        if ($service.Status -ne 'Running') {
            Start-Service $service.Name
            $service = Get-Service $service.Name
            $service.WaitForStatus('Running',[TimeSpan]::FromSeconds(90))
        }
    }

    $env:PGPASSWORD = $pgPassword

    Write-Step "Testing PostgreSQL connection on port $port..."

    $test = Invoke-Psql $psql $port 'postgres' 'SELECT 1'
    if ($test -ne '1') {
        throw 'PostgreSQL connection test returned an unexpected result.'
    }

    Write-Step 'PostgreSQL connection successful.'

    $config = $null
    $configExists = Test-Path $configFile

    if ($configExists) {
        try {
            $config = Get-Content $configFile -Raw | ConvertFrom-Json
        }
        catch {
            throw 'Existing Bazaar configuration is invalid. It was not overwritten.'
        }

        if ($config.password) {
            $appPassword = [string]$config.password
        }
        else {
            $appPassword = New-RandomSecret
        }
    }
    else {
        $appPassword = New-RandomSecret
    }

    Write-Step 'Checking Bazaar application role...'

    $roleExists = Invoke-Psql $psql $port 'postgres' `
        "SELECT 1 FROM pg_roles WHERE rolname='$role'"

    $safePassword = $appPassword.Replace("'","''")

    $safePassword = $appPassword.Replace("'","''")

    if ($roleExists -ne '1') {
        $sql = "CREATE ROLE bazaar_app LOGIN PASSWORD '$safePassword';"
        $null = Invoke-Psql $psql $port 'postgres' $sql
        Write-Step 'Application role created.'
    }
    else {
        $sql = "ALTER ROLE bazaar_app WITH LOGIN PASSWORD '$safePassword';"
        $null = Invoke-Psql $psql $port 'postgres' $sql
        Write-Step 'Application role password synchronized.'
    }

    Write-Step 'Checking Bazaar database...'

    $dbExists = Invoke-Psql $psql $port 'postgres' `
        "SELECT 1 FROM pg_database WHERE datname='$database'"

    if ($dbExists -ne '1') {
        Write-Step 'Creating a new empty Bazaar database...'
        $null = Invoke-Psql $psql $port 'postgres' `
            'CREATE DATABASE "BazaarKolchiBelMa3qoul" OWNER bazaar_app;'
        Write-Step 'New database created.'
    }
    else {
        Write-Step 'Existing Bazaar database found. Its data will be preserved.'
    }

    Write-Step 'Preparing database access...'

    $null = Invoke-Psql $psql $port 'postgres' `
        'GRANT CONNECT, TEMPORARY ON DATABASE "BazaarKolchiBelMa3qoul" TO bazaar_app;'

    $permissionSql = @'
GRANT USAGE, CREATE ON SCHEMA public TO bazaar_app;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO bazaar_app;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO bazaar_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO bazaar_app;
'@

    $null = Invoke-Psql $psql $port $database $permissionSql

    Write-Step 'Database access permissions configured.'

    Write-Step 'Checking initial administrator account...'

    $adminExists = Invoke-Psql $psql $port $database `
        "SELECT CASE WHEN to_regclass('public.users') IS NULL THEN '0' WHEN EXISTS (SELECT 1 FROM public.users WHERE username='admin') THEN '1' ELSE '0' END"

    # An active user with the manager role means the store is already
    # administered. Do not generate a second default admin credential.
    $managerExists = Invoke-Psql $psql $port $database `
        "SELECT CASE WHEN to_regclass('public.user_roles') IS NULL OR to_regclass('public.roles') IS NULL THEN '0' WHEN EXISTS (SELECT 1 FROM public.users u JOIN public.user_roles ur ON ur.user_id=u.id JOIN public.roles r ON r.id=ur.role_id WHERE u.active=true AND r.name='مدير') THEN '1' ELSE '0' END"

    $adminPassword = $null

    if ($adminExists -ne '1' -and $managerExists -ne '1') {
        if ($config -and $config.adminPassword) {
            $adminPassword = [string]$config.adminPassword
        }
        else {
            $adminPassword = (Get-Random -Minimum 100000 -Maximum 1000000).ToString()
        }

        Set-Content -Path $adminPinFile -Value $adminPassword -NoNewline -Encoding ASCII
        Write-Step 'Initial administrator password prepared.'
    }
    else {
        Remove-Item $adminPinFile -Force -ErrorAction SilentlyContinue
        if ($adminExists -eq '1') {
            Write-Step 'Existing administrator account preserved.'
        }
        else {
            Write-Step 'Existing active manager found; default admin account creation skipped.'
        }
    }

    Write-Step 'Saving local Bazaar connection settings...'

    $newConfig = [ordered]@{
        host = '127.0.0.1'
        port = $port
        database = $database
        username = $role
        password = $appPassword
        adminPassword = $adminPassword
    }

    $json = $newConfig | ConvertTo-Json
    [IO.File]::WriteAllText(
        $configFile,
        $json,
        (New-Object System.Text.UTF8Encoding($false))
    )

    Set-PrivateAcl $configFile

    Write-Step 'Local database configuration saved.'
    Write-Step 'Bazaar database preparation completed successfully.'
}
catch {
    Write-Host "[Bazaar Setup ERROR] $($_.Exception.Message)"
    exit 1
}
finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}

exit 0
