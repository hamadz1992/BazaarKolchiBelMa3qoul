param(
    [switch]$CheckOnly
)

# Detects Tailscale consistently for the Bazaar installer.
# CheckOnly: exit 0 when installed, exit 2 when missing.
# Default: download and install the official stable MSI after consent was
# obtained by the Bazaar NSIS installer.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$installerPath = $null

function Find-TailscaleExe {
    $programFilesX86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
    $candidates = @(
        (Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'),
        $(if ($programFilesX86) { Join-Path $programFilesX86 'Tailscale\tailscale.exe' })
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) }

    foreach ($candidate in $candidates) {
        return $candidate
    }

    $command = Get-Command tailscale.exe -ErrorAction SilentlyContinue
    if ($command -and $command.Source -and (Test-Path -LiteralPath $command.Source -PathType Leaf)) {
        return $command.Source
    }

    return $null
}

try {
    $existing = Find-TailscaleExe
    if ($existing) {
        Write-Output "Tailscale is already installed: $existing"
        exit 0
    }

    if ($CheckOnly) {
        Write-Output 'Tailscale is not installed.'
        exit 2
    }

    $indexUrl = 'https://pkgs.tailscale.com/stable/'
    Write-Output 'Reading the official Tailscale stable package index...'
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

    $pattern = 'href="(?<file>tailscale-setup-[0-9.]+-' + [regex]::Escape($suffix) + '\.msi)"'
    $matches = [regex]::Matches($response.Content, $pattern)
    if ($matches.Count -eq 0) {
        throw "Could not find the official stable Tailscale MSI for architecture $suffix."
    }

    $fileName = $matches[0].Groups['file'].Value
    $downloadUri = [Uri]::new([Uri]$indexUrl, $fileName).AbsoluteUri
    $installerPath = Join-Path $env:TEMP $fileName

    Write-Output "Downloading $fileName from the official Tailscale package server..."
    Invoke-WebRequest -Uri $downloadUri -OutFile $installerPath -UseBasicParsing -TimeoutSec 180

    $signature = Get-AuthenticodeSignature -FilePath $installerPath
    if ($signature.Status -ne 'Valid' -or
        -not $signature.SignerCertificate -or
        $signature.SignerCertificate.Subject -notmatch 'Tailscale') {
        throw 'The downloaded installer signature could not be verified as a valid Tailscale signature.'
    }

    Write-Output 'Starting the Tailscale installer...'
    $process = Start-Process -FilePath "$env:SystemRoot\System32\msiexec.exe" `
        -ArgumentList @('/i', "`"$installerPath`"", '/passive', '/norestart') `
        -Wait -PassThru

    if ($process.ExitCode -notin @(0, 3010)) {
        throw "Tailscale MSI installation failed with exit code $($process.ExitCode)."
    }

    $installed = Find-TailscaleExe
    if (-not $installed) {
        throw 'The installer completed, but tailscale.exe could not be found.'
    }

    Write-Output "Tailscale installed: $installed"
    Write-Output 'The store owner must open Tailscale and sign in interactively.'
    if ($process.ExitCode -eq 3010) {
        Write-Output 'Windows reported that a restart may be required.'
    }
    exit 0
}
catch {
    Write-Error $_
    exit 1
}
finally {
    if ($installerPath -and (Test-Path -LiteralPath $installerPath)) {
        Remove-Item -LiteralPath $installerPath -Force -ErrorAction SilentlyContinue
    }
}
