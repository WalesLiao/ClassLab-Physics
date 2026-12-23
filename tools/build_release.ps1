param(
    [string]$Version = ""
)

# Build the portable Windows folder distribution with a real .exe launcher.
# This script is intentionally ASCII-only (Windows PowerShell 5.1 compatibility).
# Usage: powershell -ExecutionPolicy Bypass -File tools\build_release.ps1

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not $Version) {
    $manifest = Get-Content (Join-Path $root "version.json") -Raw -Encoding UTF8 | ConvertFrom-Json
    $Version = [string]$manifest.version
}
$name = "ClassLab-Physics-$Version"
$distRoot = Join-Path $root "dist"
$outDir = Join-Path $distRoot $name
$zipPath = Join-Path $distRoot ($name + "-win-x64.zip")
$exePath = Join-Path $outDir "ClassLab-Physics.exe"
$iconPath = Join-Path $root "assets\logo.ico"
$csPath = Join-Path $root "launcher\ClassLabLauncher.cs"
$manifestPath = Join-Path $root "launcher\app.manifest"
$libDir = Join-Path $root "launcher\lib"
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"

if (-not (Test-Path $csc)) { throw "csc.exe not found: $csc" }
if (-not (Test-Path $csPath)) { throw "Launcher source not found: $csPath" }
if (-not (Test-Path $manifestPath)) { throw "DPI manifest not found: $manifestPath" }
if (-not (Test-Path $iconPath)) { throw "Icon not found: $iconPath" }

New-Item -ItemType Directory -Force -Path $distRoot | Out-Null
if (Test-Path $outDir) { Remove-Item -LiteralPath $outDir -Recurse -Force }
if (Test-Path $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$rootFiles = @(
    "index.html", "favicon.ico", "start.bat", "LICENSE", "NOTICE", "version.json"
)
foreach ($f in $rootFiles) {
    $src = Join-Path $root $f
    if (-not (Test-Path $src)) { throw "Missing release file: $f" }
    Copy-Item -LiteralPath $src -Destination (Join-Path $outDir $f) -Force
}
foreach ($d in @("src", "assets")) {
    Copy-Item -LiteralPath (Join-Path $root $d) -Destination (Join-Path $outDir $d) -Recurse -Force
}
# Note: docs/ (and README/user-agreement markdown) are intentionally NOT copied into the exe package.
# Documentation lives in the source repository workspace; the runtime agreement is inside About.

# Native WebView2 host dependencies (Microsoft.Web.WebView2 SDK 1.0.4402.50, x64).
foreach ($f in @("Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll")) {
    $src = Join-Path $libDir $f
    if (-not (Test-Path $src)) { throw "Missing WebView2 runtime DLL: $f" }
    Copy-Item -LiteralPath $src -Destination (Join-Path $outDir $f) -Force
}
$licenseOut = Join-Path $outDir "licenses"
New-Item -ItemType Directory -Force -Path $licenseOut | Out-Null
Copy-Item -LiteralPath (Join-Path $libDir "LICENSE-WebView2.txt") -Destination (Join-Path $licenseOut "LICENSE-WebView2.txt") -Force
Copy-Item -LiteralPath (Join-Path $libDir "NOTICE-WebView2.txt") -Destination (Join-Path $licenseOut "NOTICE-WebView2.txt") -Force

# Compile the WinExe host: icon, no console window, accepts a dropped .clab argument.
& $csc /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 "/out:$exePath" "/win32icon:$iconPath" "/win32manifest:$manifestPath" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll "/reference:$(Join-Path $libDir 'Microsoft.Web.WebView2.Core.dll')" "/reference:$(Join-Path $libDir 'Microsoft.Web.WebView2.WinForms.dll')" $csPath
if ($LASTEXITCODE -ne 0) { throw "csc failed with exit code $LASTEXITCODE" }
if (-not (Test-Path $exePath)) { throw "Launcher exe was not produced" }

# Portable zip (top-level folder keeps extraction tidy).
Compress-Archive -Path $outDir -DestinationPath $zipPath -Force

Write-Host ("Release folder: " + $outDir)
Write-Host ("Launcher exe : " + $exePath + " (" + (Get-Item $exePath).Length + " bytes)")
Write-Host ("Portable zip : " + $zipPath + " (" + (Get-Item $zipPath).Length + " bytes)")
