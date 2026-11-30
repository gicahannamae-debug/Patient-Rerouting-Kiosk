$ErrorActionPreference = "Stop"

$PrinterName = "KPOS_58 Printer"
$ImageWidth = 64
$ImageHeight = 40
$BandRows = 24
$BandDelayMs = 30

if ($ImageWidth % 8 -ne 0) {
  throw "ImageWidth must be a multiple of 8 for ESC/POS raster data."
}
if ($BandRows -lt 1 -or $BandDelayMs -lt 0) {
  throw "BandRows must be positive and BandDelayMs cannot be negative."
}

Get-Printer -Name $PrinterName -ErrorAction Stop | Out-Null

$nativeCode = @"
using System;
using System.Runtime.InteropServices;

[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public class RawPrinterDocInfo
{
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDatatype;
}

public static class RawPrinterSpooler
{
    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool OpenPrinter(string printerName, out IntPtr printer, IntPtr defaults);

    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern int StartDocPrinter(IntPtr printer, int level, [In] RawPrinterDocInfo docInfo);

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

if (-not ("RawPrinterSpooler" -as [type])) {
  Add-Type -TypeDefinition $nativeCode
}

function Throw-LastWin32Error {
  param([string]$Operation)
  $code = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
  $message = [ComponentModel.Win32Exception]::new($code).Message
  throw "$Operation failed ($code): $message"
}

function Send-RawBytes {
  param(
    [IntPtr]$Printer,
    [byte[]]$Bytes
  )

  [int]$written = 0
  if (-not [RawPrinterSpooler]::WritePrinter($Printer, $Bytes, $Bytes.Length, [ref]$written)) {
    Throw-LastWin32Error "WritePrinter"
  }
  if ($written -ne $Bytes.Length) {
    throw "WritePrinter accepted $written of $($Bytes.Length) bytes."
  }
}

$rowBytes = [int]($ImageWidth / 8)
$imageData = New-Object -TypeName "System.Byte[]" -ArgumentList ($rowBytes * $ImageHeight)

for ($y = 0; $y -lt $ImageHeight; $y++) {
  for ($x = 0; $x -lt $ImageWidth; $x++) {
    $diagonalDown = [math]::Abs($x - [int][math]::Round($y * ($ImageWidth - 1) / ($ImageHeight - 1))) -le 1
    $diagonalUp = [math]::Abs($x - [int][math]::Round(($ImageHeight - 1 - $y) * ($ImageWidth - 1) / ($ImageHeight - 1))) -le 1
    $border = $x -lt 2 -or $x -ge ($ImageWidth - 2) -or $y -lt 2 -or $y -ge ($ImageHeight - 2)

    if ($border -or $diagonalDown -or $diagonalUp) {
      $byteIndex = ($y * $rowBytes) + [int][math]::Floor($x / 8)
      $bit = 0x80 -shr ($x % 8)
      $imageData[$byteIndex] = [byte]($imageData[$byteIndex] -bor $bit)
    }
  }
}

$printer = [IntPtr]::Zero
$documentStarted = $false
$pageStarted = $false
$completed = $false

try {
  if (-not [RawPrinterSpooler]::OpenPrinter($PrinterName, [ref]$printer, [IntPtr]::Zero)) {
    Throw-LastWin32Error "OpenPrinter"
  }

  $docInfo = New-Object RawPrinterDocInfo
  $docInfo.pDocName = "EM5820 ESC/POS RAW test"
  $docInfo.pOutputFile = $null
  $docInfo.pDatatype = "RAW"

  if ([RawPrinterSpooler]::StartDocPrinter($printer, 1, $docInfo) -eq 0) {
    Throw-LastWin32Error "StartDocPrinter"
  }
  $documentStarted = $true

  if (-not [RawPrinterSpooler]::StartPagePrinter($printer)) {
    Throw-LastWin32Error "StartPagePrinter"
  }
  $pageStarted = $true

  Send-RawBytes -Printer $printer -Bytes ([byte[]](0x1B, 0x40))
  $testText = [Text.Encoding]::ASCII.GetBytes(
    "BICA RAW ESC/POS TEST`r`n" +
    "Text should be clear, with no v0 characters.`r`n" +
    "Raster test image follows:`r`n`r`n"
  )
  Send-RawBytes -Printer $printer -Bytes $testText

  for ($startY = 0; $startY -lt $ImageHeight; $startY += $BandRows) {
    $rows = [math]::Min($BandRows, $ImageHeight - $startY)
    $bandData = New-Object -TypeName "System.Byte[]" -ArgumentList ($rowBytes * $rows)
    [Buffer]::BlockCopy($imageData, $startY * $rowBytes, $bandData, 0, $bandData.Length)

    $header = [byte[]](
      0x1D, 0x76, 0x30, 0x00,
      ($rowBytes -band 0xFF), (($rowBytes -shr 8) -band 0xFF),
      ($rows -band 0xFF), (($rows -shr 8) -band 0xFF)
    )
    $band = New-Object -TypeName "System.Byte[]" -ArgumentList ($header.Length + $bandData.Length)
    [Buffer]::BlockCopy($header, 0, $band, 0, $header.Length)
    [Buffer]::BlockCopy($bandData, 0, $band, $header.Length, $bandData.Length)
    Send-RawBytes -Printer $printer -Bytes $band

    if (($startY + $rows) -lt $ImageHeight) {
      Start-Sleep -Milliseconds $BandDelayMs
    }
  }

  Send-RawBytes -Printer $printer -Bytes ([byte[]](0x1B, 0x64, 0x03, 0x1D, 0x56, 0x01))
  $completed = $true
}
finally {
  if ($printer -ne [IntPtr]::Zero) {
    if (-not $completed -and $documentStarted) {
      [void][RawPrinterSpooler]::AbortPrinter($printer)
    }
    if ($pageStarted) {
      [void][RawPrinterSpooler]::EndPagePrinter($printer)
    }
    if ($documentStarted -and $completed) {
      [void][RawPrinterSpooler]::EndDocPrinter($printer)
    }
    [void][RawPrinterSpooler]::ClosePrinter($printer)
  }
}

Write-Host "RAW test job submitted to '$PrinterName'. Check the printed text, raster pattern, feed, and cutter."
