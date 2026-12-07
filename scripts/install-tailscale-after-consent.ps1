
param(
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$installerPath = $null
$logDirectory = Join-Path $env:ProgramData 'Bazaar\logs'
$logPath = Join-Path $logDirectory 'tailscale-install.log'

function Write-Log {
    param([string]$Message)

    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $Message"
    Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8
    Write-Output $line
}

function Find-TailscaleExe {
    $programFilesX86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
    $candidates = @(
        (Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'),
        $(if ($programFilesX86) {
            Join-Path $programFilesX86 'Tailscale\tailscale.exe'
        })
    ) | Where-Object {
        $_ -and (Test-Path -LiteralPath $_ -PathType Leaf)
    }

    foreach ($candidate in $candidates) {
        return $candidate
    }

    $command = Get-Command tailscale.exe -ErrorAction SilentlyContinue
    if ($command -and $command.Source -and
        (Test-Path -LiteralPath $command.Source -PathType Leaf)) {
        return $command.Source
    }

    return $null
}

try {
    New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
    Write-Log 'Tailscale installation process started.'

    $existing = Find-TailscaleExe
    if ($existing) {
        Write-Log "Tailscale is already installed: $existing"
        exit 0
    }

    if ($CheckOnly) {
        Write-Log 'Tailscale is not installed.'
        exit 2
    }

    $indexUrl = 'https://pkgs.tailscale.com/stable/'
    Write-Log 'Reading the official Tailscale stable package index...'

    $response = Invoke-WebRequest -Uri $indexUrl -UseBasicParsing -TimeoutSec 45

    $arch = $env:PROCESSOR_ARCHITEW6432
    if ([string]::IsNullOrWhiteSpace($arch)) {
        $arch = $env:PROCESSOR_ARCHITECTURE
    }

    $suffix = switch -Regex ($arch) {
        '^AMD64$' { 'amd64'; break }
        '^ARM64$' { 'x86'; break }
        '^x86$'   { 'x86'; break }
        default   { throw "Unsupported Windows architecture: $arch" }
    }

    $pattern = 'href="(?<file>tailscale-setup-[0-9.]+-' +
        [regex]::Escape($suffix) + '\.msi)"'

    $matches = [regex]::Matches($response.Content, $pattern)
    if ($matches.Count -eq 0) {
        throw "Could not find the official stable Tailscale MSI for architecture $suffix."
    }

    $fileName = $matches[0].Groups['file'].Value
    $downloadUri = [Uri]::new([Uri]$indexUrl, $fileName).AbsoluteUri
    $installerPath = Join-Path $env:TEMP $fileName
    $msiLogPath = Join-Path $logDirectory 'tailscale-msi.log'

    Write-Log "Downloading $fileName from the official Tailscale server..."
    Invoke-WebRequest -Uri $downloadUri -OutFile $installerPath -UseBasicParsing -TimeoutSec 180

    Write-Log 'Verifying the downloaded installer signature...'
    $signature = Get-AuthenticodeSignature -FilePath $installerPath

    if ($signature.Status -ne 'Valid' -or
        -not $signature.SignerCertificate -or
        $signature.SignerCertificate.Subject -notmatch 'Tailscale') {
        throw 'The downloaded installer signature could not be verified as a valid Tailscale signature.'
    }

    Write-Log 'Signature verified. Starting silent installation...'

    $arguments = "/i `"$installerPath`" /qn /norestart /l*v `"$msiLogPath`""

    $process = Start-Process `
        -FilePath "$env:SystemRoot\System32\msiexec.exe" `
        -ArgumentList $arguments `
        -Wait -PassThru

    if ($process.ExitCode -notin @(0, 3010)) {
        throw "Tailscale MSI installation failed with exit code $($process.ExitCode)."
    }

    $installed = Find-TailscaleExe
    if (-not $installed) {
        throw 'The installer completed, but tailscale.exe could not be found.'
    }

    Write-Log "Tailscale installed successfully: $installed"
    Write-Log 'The store owner must open Tailscale and sign in interactively.'

    if ($process.ExitCode -eq 3010) {
        Write-Log 'Windows reported that a restart may be required.'
    }

    exit 0
}
catch {
    try {
        Write-Log "ERROR: $($_.Exception.Message)"
    }
    catch {
        Write-Error $_
    }
    exit 1
}
finally {
    if ($installerPath -and (Test-Path -LiteralPath $installerPath)) {
        Remove-Item -LiteralPath $installerPath -Force -ErrorAction SilentlyContinue
    }
}
