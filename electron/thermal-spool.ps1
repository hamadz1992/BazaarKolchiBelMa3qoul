param(
  [Parameter(Mandatory=$true)][string]$PrinterName,
  [Parameter(Mandatory=$true)][string]$DataPath
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $DataPath)) { throw "RAW data file not found." }

$source = @'
using System;
using System.Runtime.InteropServices;
public class BazaarRawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public class DOC_INFO_1 {
    public string pDocName;
    public string pOutputFile;
    public string pDataType;
  }
  [DllImport("winspool.drv", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool OpenPrinter(string pPrinterName, out IntPtr phPrinter, IntPtr pDefault);
  [DllImport("winspool.drv", SetLastError=true)]
  public static extern bool ClosePrinter(IntPtr hPrinter);
  [DllImport("winspool.drv", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern int StartDocPrinter(IntPtr hPrinter, int level, [In] DOC_INFO_1 di);
  [DllImport("winspool.drv", SetLastError=true)]
  public static extern bool EndDocPrinter(IntPtr hPrinter);
  [DllImport("winspool.drv", SetLastError=true)]
  public static extern bool StartPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.drv", SetLastError=true)]
  public static extern bool EndPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.drv", SetLastError=true)]
  public static extern bool WritePrinter(IntPtr hPrinter, byte[] pBuf, int cbBuf, out int pcWritten);
}
'@
Add-Type -TypeDefinition $source

$bytes = [System.IO.File]::ReadAllBytes($DataPath)
if ($bytes.Length -lt 14) { throw "RAW receipt data is too short." }
$handle = [IntPtr]::Zero
if (-not [BazaarRawPrinter]::OpenPrinter($PrinterName, [ref]$handle, [IntPtr]::Zero)) {
  throw "OpenPrinter failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
}
$docStarted = $false
$pageStarted = $false

function Write-RawBytes([IntPtr]$PrinterHandle, [byte[]]$Buffer, [int]$Start, [int]$Length) {
  $sent = 0
  while ($sent -lt $Length) {
    $remaining = $Length - $sent
    $piece = New-Object byte[] $remaining
    [Array]::Copy($Buffer, $Start + $sent, $piece, 0, $remaining)
    $written = 0
    if (-not [BazaarRawPrinter]::WritePrinter($PrinterHandle, $piece, $piece.Length, [ref]$written)) {
      throw "WritePrinter failed at byte $($Start + $sent): $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
    }
    if ($written -le 0) { throw "WritePrinter returned zero bytes at byte $($Start + $sent)." }
    $sent += $written
  }
}

try {
  $doc = New-Object -TypeName 'BazaarRawPrinter+DOC_INFO_1'
  $doc.pDocName = "Bazaar Thermal Receipt"
  $doc.pDataType = "RAW"
  $job = [BazaarRawPrinter]::StartDocPrinter($handle, 1, $doc)
  if ($job -eq 0) { throw "StartDocPrinter failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
  $docStarted = $true
  if (-not [BazaarRawPrinter]::StartPagePrinter($handle)) { throw "StartPagePrinter failed." }
  $pageStarted = $true

  # Preamble: ESC @, ESC a 1, ESC 3 24.
  if ($bytes.Length -lt 8 -or $bytes[0] -ne 0x1B -or $bytes[1] -ne 0x40 -or
      $bytes[2] -ne 0x1B -or $bytes[3] -ne 0x61 -or $bytes[4] -ne 0x01 -or
      $bytes[5] -ne 0x1B -or $bytes[6] -ne 0x33 -or $bytes[7] -ne 24) {
    throw "Unexpected ESC/POS graphics preamble."
  }

  Write-RawBytes $handle $bytes 0 8
  $offset = 8
  $stripeCount = 0
  while ($offset + 5 -le $bytes.Length -and
         $bytes[$offset] -eq 0x1B -and $bytes[$offset + 1] -eq 0x2A -and $bytes[$offset + 2] -eq 33) {
    $columns = [int]$bytes[$offset + 3] + ([int]$bytes[$offset + 4] * 256)
    if ($columns -lt 1 -or $columns -gt 2048) { throw "Invalid ESC * graphics width at byte $offset." }
    $commandLength = 5 + ($columns * 3) + 1
    if ($offset + $commandLength -gt $bytes.Length) { throw "Incomplete ESC * graphics stripe at byte $offset." }
    if ($bytes[$offset + $commandLength - 1] -ne 0x0A) { throw "Missing line-feed after graphics stripe at byte $offset." }

    Write-RawBytes $handle $bytes $offset $commandLength
    $offset += $commandLength
    $stripeCount++
    # Each ESC * command is a complete 24-dot image stripe followed by LF.
    Start-Sleep -Milliseconds 25
  }
  if ($stripeCount -eq 0) { throw "No ESC * graphics stripes were found." }
  if ($offset -lt $bytes.Length) { Write-RawBytes $handle $bytes $offset ($bytes.Length - $offset) }
}
finally {
  if ($pageStarted) { [void][BazaarRawPrinter]::EndPagePrinter($handle) }
  if ($docStarted) { [void][BazaarRawPrinter]::EndDocPrinter($handle) }
  [void][BazaarRawPrinter]::ClosePrinter($handle)
}
