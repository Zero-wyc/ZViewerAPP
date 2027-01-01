param(
  [ValidateSet('aarch64', 'x86_64')]
  [string]$Arch = 'aarch64',
  [string]$Sdk = $env:DEVECO_SDK_HOME,
  [string]$RustToolchain = $env:ZV_RUST_TOOLCHAIN,
  [switch]$Install
)

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if ([string]::IsNullOrWhiteSpace($Sdk)) {
  throw 'Pass -Sdk with the DevEco OpenHarmony native SDK directory or set DEVECO_SDK_HOME.'
}
$Sdk = (Resolve-Path $Sdk).Path
if (!(Test-Path (Join-Path $Sdk 'llvm\bin\clang.exe'))) { throw "Invalid OpenHarmony native SDK: $Sdk" }
if ([string]::IsNullOrWhiteSpace($RustToolchain)) { $RustToolchain = '1.95-x86_64-pc-windows-gnu' }

$commit = '2d5d1c9ee8538dbed4e3111f4f19e73a279a7d3c'
$archiveUrl = "https://github.com/EasyTier/EasyTier/archive/$commit.zip"
$tempRoot = Join-Path ([IO.Path]::GetTempPath()) ("zviewer-easytier-ohos-" + [Guid]::NewGuid().ToString('N'))
$archive = Join-Path $tempRoot 'easytier.zip'
$sourceRoot = Join-Path $tempRoot "EasyTier-$commit"
$target = "$Arch-unknown-linux-ohos"
$abi = if ($Arch -eq 'aarch64') { 'arm64-v8a' } else { 'x86_64' }
$outputRoot = Join-Path $repo 'native\easytier-ohos\build-output'
$output = Join-Path $outputRoot $abi

try {
  New-Item -ItemType Directory -Force -Path $tempRoot, $output | Out-Null
  Invoke-WebRequest -Uri $archiveUrl -OutFile $archive
  Expand-Archive -LiteralPath $archive -DestinationPath $tempRoot -Force
  Copy-Item -LiteralPath (Join-Path $repo 'native\easytier-ohos\bridge') -Destination (Join-Path $sourceRoot 'bridge') -Recurse -Force

  $wrapper = Join-Path $tempRoot 'ohos-linker.exe'
  & rustc "+$RustToolchain" --target x86_64-pc-windows-gnu --edition=2021 (Join-Path $repo 'native\easytier-ohos\ohos-linker.rs') -o $wrapper
  if ($LASTEXITCODE) { throw 'Unable to build the OpenHarmony linker wrapper.' }

  $env:TEMP = $tempRoot
  $env:TMP = $tempRoot
  $env:OHOS_NATIVE = $Sdk
  $env:ZV_ARCH = $Arch
  $env:CARGO_TARGET_DIR = Join-Path $tempRoot 'cargo-target'
  $tag = $target.Replace('-', '_')
  Set-Item "Env:CC_$tag" $wrapper
  Set-Item "Env:AR_$tag" (Join-Path $Sdk 'llvm\bin\llvm-ar.exe')
  Set-Item "Env:CARGO_TARGET_$($tag.ToUpper())_LINKER" $wrapper

  & cargo "+$RustToolchain" build --locked --release --manifest-path (Join-Path $sourceRoot 'bridge\Cargo.toml') --target $target -j 10
  if ($LASTEXITCODE) { throw 'EasyTier bridge compilation failed.' }
  $built = Join-Path $env:CARGO_TARGET_DIR "$target\release\libzvmesh.so"
  Copy-Item -LiteralPath $built -Destination (Join-Path $output 'libzvmesh.so') -Force
  $readelf = Join-Path $Sdk 'llvm\bin\llvm-readelf.exe'
  & $readelf -h -d -W (Join-Path $output 'libzvmesh.so') | Set-Content (Join-Path $output 'elf.txt')
  if ($LASTEXITCODE) { throw 'Unable to inspect the built ELF.' }
  $elf = Get-Content (Join-Path $output 'elf.txt') -Raw
  $expectedMachine = if ($Arch -eq 'aarch64') { 'AArch64' } else { 'Advanced Micro Devices X86-64' }
  if ($elf -notmatch [regex]::Escape($expectedMachine)) { throw "Built ELF does not target $Arch." }
  Write-Output (Get-Item (Join-Path $output 'libzvmesh.so') | Select-Object FullName, Length)
  if ($Install) {
    if ($Arch -ne 'aarch64') { throw '-Install is allowed only for the formal arm64 library.' }
    $destination = Join-Path $repo 'ZV-HarmonyOS\entry\libs\arm64-v8a\libzvmesh.so'
    Copy-Item -LiteralPath (Join-Path $output 'libzvmesh.so') -Destination $destination -Force
    Write-Output "Installed $destination"
  }
}
finally {
  Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
