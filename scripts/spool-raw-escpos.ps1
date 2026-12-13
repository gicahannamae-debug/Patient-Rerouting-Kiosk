param(
  [Parameter(Mandatory = $true)]
  [string]$PrinterName,

  [ValidateRange(0, 2000)]
  [int]$BandDelayMs = 30
)

$ErrorActionPreference = "Stop"
$MaximumBandBytes = 65536
$MaximumJobBytes = 8 * 1024 * 1024

$nativeCode = @"
using System;
using System.Runtime.InteropServices;

[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public class RawSpoolerDocInfo
{
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDatatype;
}

public static class RawEscPosSpooler
{
    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool OpenPrinter(string printerName, out IntPtr printer, IntPtr defaults);

    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern int StartDocPrinter(IntPtr printer, int level, [In] RawSpoolerDocInfo docInfo);

    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool StartPagePrinter(IntPtr printer);

    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool WritePrinter(IntPtr printer, byte[] bytes, int count, out int written);

    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool EndPagePrinter(IntPtr printer);

    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool EndDocPrinter(IntPtr printer);

    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool AbortPrinter(IntPtr printer);

    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool ClosePrinter(IntPtr printer);
}
"@

if (-not ("RawEscPosSpooler" -as [type])) {
  Add-Type -TypeDefinition $nativeCode
}

function Throw-LastWin32Error {
  param([string]$Operation)
  $code = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
  $message = [System.ComponentModel.Win32Exception]::new($code).Message
  throw "$Operation failed ($code): $message"
}

function Send-RawBytes {
  param(
    [IntPtr]$Printer,
    [byte[]]$Bytes
  )

  [int]$written = 0
  if (-not [RawEscPosSpooler]::WritePrinter($Printer, $Bytes, $Bytes.Length, [ref]$written)) {
    Throw-LastWin32Error "WritePrinter"
  }
  if ($written -ne $Bytes.Length) {
    throw "WritePrinter accepted $written of $($Bytes.Length) bytes."
  }
}

$bands = New-Object -TypeName "System.Collections.ArrayList"
$jobBytes = 0
while (($line = [Console]::In.ReadLine()) -ne $null) {
  if ([string]::IsNullOrWhiteSpace($line)) {
    continue
  }
  if ($line.Length -gt [math]::Ceiling($MaximumBandBytes * 4 / 3) + 4) {
    throw "A RAW print band exceeds the allowed size."
  }

  $band = [Convert]::FromBase64String($line)
  if ($band.Length -eq 0 -or $band.Length -gt $MaximumBandBytes) {
    throw "A RAW print band has an invalid size."
  }
  $jobBytes += $band.Length
  if ($jobBytes -gt $MaximumJobBytes) {
    throw "RAW print job exceeds the allowed size."
  }
  [void]$bands.Add($band)
}

if ($bands.Count -eq 0) {
  throw "No RAW print bands were received."
}

$printer = [IntPtr]::Zero
$documentStarted = $false
$pageStarted = $false
$completed = $false
$failure = $null

try {
  Get-Printer -Name $PrinterName -ErrorAction Stop | Out-Null
  if (-not [RawEscPosSpooler]::OpenPrinter($PrinterName, [ref]$printer, [IntPtr]::Zero)) {
    Throw-LastWin32Error "OpenPrinter"
  }

  $docInfo = New-Object RawSpoolerDocInfo
  $docInfo.pDocName = "BICA thermal ticket"
  $docInfo.pOutputFile = $null
  $docInfo.pDatatype = "RAW"

  if ([RawEscPosSpooler]::StartDocPrinter($printer, 1, $docInfo) -eq 0) {
    Throw-LastWin32Error "StartDocPrinter"
  }
  $documentStarted = $true

  if (-not [RawEscPosSpooler]::StartPagePrinter($printer)) {
    Throw-LastWin32Error "StartPagePrinter"
  }
  $pageStarted = $true

  for ($index = 0; $index -lt $bands.Count; $index++) {
    Send-RawBytes -Printer $printer -Bytes $bands[$index]
    if ($index -lt ($bands.Count - 1) -and $BandDelayMs -gt 0) {
      Start-Sleep -Milliseconds $BandDelayMs
    }
  }

  [Console]::Out.WriteLine("RAW_PRINT_DATA_ACCEPTED")
  [Console]::Out.Flush()

  if (-not [RawEscPosSpooler]::EndPagePrinter($printer)) {
    Throw-LastWin32Error "EndPagePrinter"
  }
  $pageStarted = $false

  if (-not [RawEscPosSpooler]::EndDocPrinter($printer)) {
    Throw-LastWin32Error "EndDocPrinter"
  }
  $documentStarted = $false
  $completed = $true
}
catch {
  $failure = $_.Exception.Message
}
finally {
  if ($printer -ne [IntPtr]::Zero) {
    if (-not $completed -and $documentStarted) {
      [void][RawEscPosSpooler]::AbortPrinter($printer)
    }
    if ($pageStarted) {
      [void][RawEscPosSpooler]::EndPagePrinter($printer)
    }
    [void][RawEscPosSpooler]::ClosePrinter($printer)
  }
}

if ($failure) {
  [Console]::Error.WriteLine($failure)
  exit 1
}

[Console]::Out.WriteLine("RAW ticket job accepted by '$PrinterName'.")
