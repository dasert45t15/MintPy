$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$Pkg = Get-Content (Join-Path $Root "package.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$Version = [string]$Pkg.version
$ReleasesDir = Join-Path $Root "releases"
$OutExe = Join-Path $ReleasesDir "MintPy-Setup.exe"
$PortableZip = Join-Path $ReleasesDir "MintPy-Portable-v$Version-win64.zip"
$BinDir = Join-Path $Root "bin"
$YtdlpExe = Join-Path $BinDir "yt-dlp.exe"

# Ensure bundled yt-dlp.exe is present so music works out-of-the-box after install
if (-not (Test-Path $YtdlpExe) -or ((Get-Item $YtdlpExe).Length -lt 1000000)) {
  Write-Host "Downloading latest yt-dlp.exe into bin\..."
  New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -Uri "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe" -OutFile $YtdlpExe -UseBasicParsing
  if (-not (Test-Path $YtdlpExe) -or ((Get-Item $YtdlpExe).Length -lt 1000000)) {
    throw "Failed to download yt-dlp.exe"
  }
}

New-Item -ItemType Directory -Force -Path $ReleasesDir | Out-Null

# Build matching compact Portable x64 zip (includes bin/yt-dlp.exe, excludes mobile-only wallpapers)
$Stage = Join-Path $env:TEMP ("mintpy_portable_" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $Stage | Out-Null
try {
  Copy-Item (Join-Path $ReleasesDir "MintPy-Native.exe"), (Join-Path $ReleasesDir "WebView2Loader.dll"), (Join-Path $Root "package.json"), (Join-Path $Root "LICENSE"), (Join-Path $Root "README.md") -Destination $Stage
  New-Item -ItemType Directory -Force -Path (Join-Path $Stage "bin") | Out-Null
  Copy-Item $YtdlpExe -Destination (Join-Path $Stage "bin\yt-dlp.exe")
  Copy-Item -Recurse (Join-Path $Root "shared") -Destination (Join-Path $Stage "shared")
  Copy-Item -Recurse (Join-Path $Root "src") -Destination (Join-Path $Stage "src")
  Copy-Item -Recurse (Join-Path $Root "assets") -Destination (Join-Path $Stage "assets")
  $MobThemesInPortable = Join-Path $Stage "assets\themes\mobile"
  if (Test-Path $MobThemesInPortable) {
    Remove-Item -Recurse -Force $MobThemesInPortable
  }
  Get-ChildItem -Path (Join-Path $Stage "assets") -Filter "*-chroma.png" -Recurse -ErrorAction SilentlyContinue | Remove-Item -Force
  if (Test-Path $PortableZip) { Remove-Item -Force $PortableZip }
  Compress-Archive -Path (Join-Path $Stage "*") -DestinationPath $PortableZip -CompressionLevel Optimal
} finally {
  if (Test-Path $Stage) { Remove-Item -Recurse -Force $Stage }
}

# Find g++ in PATH or WinGet WinLibs package to compile Player-Styled Native Setup
$GppCmd = Get-Command g++ -ErrorAction SilentlyContinue
if ($GppCmd) {
  $Gpp = $GppCmd.Source
} else {
  $Found = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Filter "g++.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $Found) { throw "g++.exe not found. Install WinLibs MinGW-w64 UCRT." }
  $Gpp = $Found.FullName
}

$GccBinDir = Split-Path $Gpp
$Windres = Join-Path $GccBinDir "windres.exe"
$SetupSrc = Join-Path $Root "native\src\setup_main.cpp"
$SetupRc = Join-Path $Root "native\res\setup_resource.rc"
$SetupRes = Join-Path $env:TEMP ("mintpy_setup_res_" + [guid]::NewGuid().ToString("N") + ".res")
$StubExe = Join-Path $env:TEMP ("mintpy_setup_stub_" + [guid]::NewGuid().ToString("N") + ".exe")

try {
  Write-Host "Compiling MintPy v$Version rounded Zen Setup using $Gpp..."
  $VerParts = $Version.Split('.')
  $vMaj = if ($VerParts.Length -ge 1) { [int]$VerParts[0] } else { 6 }
  $vMin = if ($VerParts.Length -ge 2) { [int]$VerParts[1] } else { 0 }
  $vPat = if ($VerParts.Length -ge 3) { [int]($VerParts[2] -replace '[^0-9].*','') } else { 0 }
  $Sources = @($SetupSrc)
  if ((Test-Path $Windres) -and (Test-Path $SetupRc)) {
    & $Windres "-DVER_MAJOR=$vMaj" "-DVER_MINOR=$vMin" "-DVER_PATCH=$vPat" -I (Split-Path $SetupRc) -i $SetupRc -O coff -o $SetupRes
    if ($LASTEXITCODE -eq 0 -and (Test-Path $SetupRes)) {
      $Sources += $SetupRes
    }
  }

  $CompileArgs = @(
    "-std=c++20",
    "-O2",
    "-DNDEBUG",
    "-DUNICODE",
    "-D_UNICODE",
    "-DWINVER=0x0A00",
    "-D_WIN32_WINNT=0x0A00",
    "-DMINTPY_VERSION_STR=$Version",
    "-finput-charset=UTF-8",
    "-municode",
    "-mwindows"
  ) + $Sources + @(
    "-o", $StubExe,
    "-static",
    "-static-libgcc",
    "-static-libstdc++",
    "-lgdiplus",
    "-ldwmapi",
    "-lole32",
    "-lshell32",
    "-lshlwapi",
    "-luuid",
    "-ladvapi32",
    "-luser32",
    "-lgdi32"
  )

  & $Gpp @CompileArgs
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path $StubExe)) {
    throw "Failed to compile MintPy-Setup stub (exit code $LASTEXITCODE)"
  }

  # Combine [Setup Stub EXE] + [Portable ZIP] + [24-byte PayloadFooter] into self-extracting MintPy-Setup.exe
  $StubLen = [uint64](Get-Item $StubExe).Length
  $ZipLen = [uint64](Get-Item $PortableZip).Length

  if (Test-Path $OutExe) { Remove-Item -Force $OutExe }
  $OutStream = [System.IO.File]::Create($OutExe)
  try {
    $StubStream = [System.IO.File]::OpenRead($StubExe)
    try { $StubStream.CopyTo($OutStream) } finally { $StubStream.Dispose() }

    $ZipStream = [System.IO.File]::OpenRead($PortableZip)
    try { $ZipStream.CopyTo($OutStream) } finally { $ZipStream.Dispose() }

    $Bw = New-Object System.IO.BinaryWriter($OutStream, [System.Text.Encoding]::ASCII, $true)
    try {
      $Bw.Write($StubLen)
      $Bw.Write($ZipLen)
      $Bw.Write([System.Text.Encoding]::ASCII.GetBytes("MINTPYZ1"))
      $Bw.Flush()
    } finally {
      $Bw.Dispose()
    }
  } finally {
    $OutStream.Dispose()
  }
} finally {
  if (Test-Path $SetupRes) { Remove-Item -Force $SetupRes -ErrorAction SilentlyContinue }
  if (Test-Path $StubExe) { Remove-Item -Force $StubExe -ErrorAction SilentlyContinue }
}

if (-not ((Test-Path $OutExe) -and ((Get-Item $OutExe).Length -gt 1000000))) {
  throw "Installer was not created or is too small: $OutExe"
}

# Clean up old PC installer & portable artifacts after verified build
$ProtectedNames = @("MintPy-Native.exe", "MintPy-Setup.exe", (Split-Path $PortableZip -Leaf), "WebView2Loader.dll")
$OldInstallerPatterns = @(
  "MintPy Setup *.exe",
  "MintPy-Setup-*.exe",
  "MintPy *.exe",
  "MintPy-Portable-*.zip",
  "*.blockmap",
  "builder-*.yml",
  "latest.yml"
)
foreach ($Pattern in $OldInstallerPatterns) {
  Get-ChildItem -Path $ReleasesDir -Filter $Pattern -File -ErrorAction SilentlyContinue | ForEach-Object {
    if ($_.Name -notin $ProtectedNames -and $_.Extension -ne ".apk") {
      Remove-Item -Force $_.FullName -ErrorAction SilentlyContinue
      Write-Host "Removed old PC artifact: $($_.Name)"
    }
  }
}

$SizeMB = [math]::Round((Get-Item $OutExe).Length / 1MB, 2)
$ZipMB = [math]::Round((Get-Item $PortableZip).Length / 1MB, 2)
Write-Host "SUCCESS! Created $OutExe ($SizeMB MB) and $PortableZip ($ZipMB MB)"
