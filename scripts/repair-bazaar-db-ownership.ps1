[CmdletBinding()]
param(
    [string]$DatabaseName = 'BazaarKolchiBelMa3qoul'
)

$ErrorActionPreference = 'Stop'
$role = 'bazaar_app'
$secretFile = Join-Path (Join-Path $env:ProgramData 'Bazaar') 'postgres-password.txt'
$previousPgPassword = $env:PGPASSWORD

function Write-Step([string]$Message) {
    Write-Host "[Bazaar DB Repair] $Message"
}

function Invoke-Psql {
    param(
        [Parameter(Mandatory=$true)][string]$Exe,
        [Parameter(Mandatory=$true)][int]$Port,
        [Parameter(Mandatory=$true)][string]$TargetDatabase,
        [Parameter(Mandatory=$true)][string]$Sql
    )

    $token = [guid]::NewGuid().ToString('N')
    $sqlFile = Join-Path $env:TEMP ("bazaar-owner-repair-" + $token + '.sql')
    $stdoutFile = Join-Path $env:TEMP ("bazaar-owner-repair-" + $token + '.stdout')
    $stderrFile = Join-Path $env:TEMP ("bazaar-owner-repair-" + $token + '.stderr')

    try {
        [IO.File]::WriteAllText(
            $sqlFile,
            $Sql,
            (New-Object System.Text.UTF8Encoding($false))
        )

        # Start-Process captures native stdout/stderr as files. This avoids
        # Windows PowerShell 5.1 converting PostgreSQL NOTICE output into
        # NativeCommandError records when ErrorActionPreference is Stop.
        $arguments = @(
            '-X', '-h', '127.0.0.1', '-p', [string]$Port,
            '-U', 'postgres', '-d', $TargetDatabase,
            '-w', '-v', 'ON_ERROR_STOP=1', '-tA', '-f', ('"' + $sqlFile + '"')
        )
        $process = Start-Process -FilePath $Exe -ArgumentList $arguments `
            -NoNewWindow -Wait -PassThru `
            -RedirectStandardOutput $stdoutFile `
            -RedirectStandardError $stderrFile

        $stdout = ''
        $stderr = ''
        if (Test-Path -LiteralPath $stdoutFile) {
            $stdout = [IO.File]::ReadAllText($stdoutFile).Trim()
        }
        if (Test-Path -LiteralPath $stderrFile) {
            $stderr = [IO.File]::ReadAllText($stderrFile).Trim()
        }

        if ($process.ExitCode -ne 0) {
            $details = $stdout
            if (-not [string]::IsNullOrWhiteSpace($stderr)) {
                if ($details) { $details += "`n" }
                $details += $stderr
            }
            throw "PostgreSQL command failed with exit code $($process.ExitCode). $details"
        }

        return $stdout
    }
    finally {
        Remove-Item -LiteralPath $sqlFile -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $stdoutFile -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $stderrFile -Force -ErrorAction SilentlyContinue
    }
}

try {
    if ($DatabaseName -notmatch '^[A-Za-z0-9_]+$') {
        throw 'Invalid database name. Only letters, numbers, and underscores are allowed.'
    }

    Write-Step 'Locating the PostgreSQL service...'
    $services = @(
        Get-CimInstance Win32_Service |
        Where-Object {
            $_.Name -match 'postgres' -or $_.PathName -match '(?i)pg_ctl\.exe'
        }
    )

    if ($services.Count -ne 1) {
        throw "Expected exactly one PostgreSQL service; found $($services.Count). No database objects were changed."
    }

    $service = $services[0]
    $exeMatch = [regex]::Match($service.PathName, '"([^"]*pg_ctl\.exe)"')
    $dataMatch = [regex]::Match($service.PathName, '(?i)-D\s+"([^"]+)"')

    if (-not $exeMatch.Success -or -not $dataMatch.Success) {
        throw 'Could not safely identify PostgreSQL installation paths. No database objects were changed.'
    }

    $pgBin = Split-Path $exeMatch.Groups[1].Value -Parent
    $psql = Join-Path $pgBin 'psql.exe'
    if (-not (Test-Path -LiteralPath $psql)) {
        throw "PostgreSQL psql.exe was not found: $psql"
    }

    $port = 5432
    foreach ($file in @(
        (Join-Path $dataMatch.Groups[1].Value 'postgresql.conf'),
        (Join-Path $dataMatch.Groups[1].Value 'postgresql.auto.conf')
    )) {
        if (Test-Path -LiteralPath $file) {
            $line = Select-String -LiteralPath $file -Pattern '^\s*port\s*=\s*(\d+)' |
                Select-Object -Last 1
            if ($line) {
                $port = [int]$line.Matches[0].Groups[1].Value
            }
        }
    }

    $status = Get-Service -Name $service.Name
    if ($status.Status -ne 'Running') {
        Start-Service -Name $service.Name
        (Get-Service -Name $service.Name).WaitForStatus(
            'Running',
            [TimeSpan]::FromSeconds(60)
        )
    }

    if (-not (Test-Path -LiteralPath $secretFile)) {
        throw 'Saved PostgreSQL administrator credential was not found. No database objects were changed.'
    }

    $env:PGPASSWORD = (Get-Content -LiteralPath $secretFile -Raw).Trim()
    if ([string]::IsNullOrWhiteSpace($env:PGPASSWORD)) {
        throw 'Saved PostgreSQL administrator credential is empty. No database objects were changed.'
    }

    $roleExists = Invoke-Psql -Exe $psql -Port $port -TargetDatabase 'postgres' `
        -Sql "SELECT 1 FROM pg_roles WHERE rolname='$role';"
    if ($roleExists -ne '1') {
        throw "Role '$role' does not exist. No database objects were changed."
    }

    $safeDb = $DatabaseName.Replace("'", "''")
    $dbExists = Invoke-Psql -Exe $psql -Port $port -TargetDatabase 'postgres' `
        -Sql "SELECT 1 FROM pg_database WHERE datname='$safeDb';"
    if ($dbExists -ne '1') {
        throw "Database '$DatabaseName' does not exist. No database objects were changed."
    }

    Write-Step "Checking only public.store_settings in database '$DatabaseName'..."

    $currentOwner = Invoke-Psql -Exe $psql -Port $port -TargetDatabase $DatabaseName -Sql @'
SELECT pg_get_userbyid(c.relowner)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname = 'store_settings'
  AND c.relkind IN ('r', 'p');
'@

    if ([string]::IsNullOrWhiteSpace($currentOwner)) {
        $publicTableCount = Invoke-Psql -Exe $psql -Port $port -TargetDatabase $DatabaseName -Sql @'
SELECT COUNT(*)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind IN ('r', 'p')
  AND c.relname NOT LIKE 'pg_%';
'@

        if ($publicTableCount -eq '0') {
            Write-Step 'The public schema is empty on a fresh database. Ownership repair is deferred because migrations have not created store_settings yet.'
            Write-Step 'The application will create the schema using bazaar_app, which already owns the new database.'
            exit 0
        }

        throw "public.store_settings was not found in '$DatabaseName', but the public schema already contains $publicTableCount table(s). No database objects were changed."
    }

    if ($currentOwner -ne $role) {
        Write-Step "Changing public.store_settings owner from '$currentOwner' to '$role'..."
        $null = Invoke-Psql -Exe $psql -Port $port -TargetDatabase $DatabaseName `
            -Sql 'ALTER TABLE public.store_settings OWNER TO bazaar_app;'
    }
    else {
        Write-Step 'public.store_settings is already owned by bazaar_app.'
    }

    $verifiedOwner = Invoke-Psql -Exe $psql -Port $port -TargetDatabase $DatabaseName -Sql @'
SELECT pg_get_userbyid(c.relowner)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname = 'store_settings'
  AND c.relkind IN ('r', 'p');
'@

    if ($verifiedOwner -ne $role) {
        throw "Ownership verification failed. Current owner: '$verifiedOwner'."
    }

    Write-Step 'Verified: public.store_settings is owned by bazaar_app.'
    Write-Step 'No other table, sequence, function, or application data was changed.'
}
catch {
    Write-Host "[Bazaar DB Repair ERROR] $($_.Exception.Message)"
    exit 1
}
finally {
    if ($null -eq $previousPgPassword) {
        Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    }
    else {
        $env:PGPASSWORD = $previousPgPassword
    }
}

exit 0
