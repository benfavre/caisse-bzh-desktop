# NSIS writes shortcuts and uninstall keys. Only run on an ephemeral hosted VM.
$ErrorActionPreference = 'Stop'
if ($env:WINDOWS_TEST_RUNNER -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
  throw 'This installation test requires a disposable GitHub-hosted Windows runner.'
}
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$setup = (Resolve-Path "release/caisse-bzh-$version-win-x64.exe").Path
$folder = Join-Path $env:RUNNER_TEMP 'CaisseTest'
$exe = Join-Path $folder 'caisse.bzh.exe'
$uninstall = Join-Path $folder 'Uninstall caisse.bzh.exe'
if (Test-Path $folder) { throw 'Expected an empty test machine.' }
$app = $null
try {
  if ($env:WINDOWS_SIGNING_PUBLISHER) {
    ./scripts/verify-windows-signature.ps1 -Path $setup -Publisher $env:WINDOWS_SIGNING_PUBLISHER
  } else {
    Write-Host '::warning::Unsigned internal Windows test only. Authenticode and the signed upgrade remain unverified.'
  }
  # NSIS requires an unquoted /D option at the very end.
  $installer = Start-Process $setup -ArgumentList "/S /D=$folder" -Wait -PassThru
  if ($installer.ExitCode -ne 0) { throw "Installer exit code $($installer.ExitCode)" }
  $files = @(
    'caisse.bzh.exe', 'resources/app.asar', 'resources/app-update.yml',
    'resources/aot/prism-worker.exe', 'resources/aot/caisse.json',
    'resources/aot/vcruntime140.dll', 'resources/aot/vcruntime140_1.dll',
    'resources/aot/fonts/register-heading.ttf', 'resources/aot/fonts/register-body.ttf', 'resources/aot/fonts/register-mono.ttf'
  )
  foreach ($file in $files) {
    $expected = Get-FileHash (Join-Path 'release/win-unpacked' $file)
    $actual = Get-FileHash (Join-Path $folder $file)
    if ($expected.Hash -ne $actual.Hash) { throw "Installed file does not match the build: $file" }
  }
  foreach ($name in 'vcruntime140.dll', 'vcruntime140_1.dll') {
    $signature = Get-AuthenticodeSignature -LiteralPath (Join-Path $folder "resources/aot/$name")
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation,') {
      throw "Invalid Microsoft runtime signature on $name"
    }
  }
  if (!(Test-Path $uninstall)) { throw 'Missing NSIS uninstaller.' }
  if ($env:WINDOWS_SIGNING_PUBLISHER) {
    $worker = Join-Path $folder 'resources/aot/prism-worker.exe'
    foreach ($binary in $exe, $worker, $uninstall) {
      ./scripts/verify-windows-signature.ps1 -Path $binary -Publisher $env:WINDOWS_SIGNING_PUBLISHER
    }
    $manifest = Get-Content (Join-Path $folder 'resources/aot/manifest.json') -Raw | ConvertFrom-Json
    if ($manifest.workerSha256 -ne (Get-FileHash $worker).Hash -or $manifest.workerBytes -ne (Get-Item $worker).Length) {
      throw 'Signed PRISM worker does not match the installed manifest.'
    }
  }
  node scripts/test-packaged.mjs $exe
  if ($LASTEXITCODE -ne 0) { throw 'Installed offline checkout failed.' }
  if ($env:GITHUB_EVENT_NAME -eq 'workflow_dispatch' -and $env:GITHUB_REF_TYPE -eq 'branch') {
    node scripts/test-virtual-shop.mjs (Join-Path $folder 'resources') 10000 5000
    if ($LASTEXITCODE -ne 0) { throw 'Installed virtual shop failed.' }
  }
  $app = Start-Process $exe -ArgumentList '--host-resolver-rules="MAP * ~NOTFOUND"' -PassThru
  $deadline = (Get-Date).AddSeconds(30)
  do {
    Start-Sleep -Milliseconds 500
    $app.Refresh()
    if ($app.HasExited) { throw 'Application exited before opening a window.' }
  } until ($app.MainWindowHandle -ne 0 -or (Get-Date) -ge $deadline)
  if ($app.MainWindowHandle -eq 0) { throw 'No application window.' }
  Start-Sleep -Seconds 3
  $app.Refresh()
  if ($app.HasExited -or !$app.Responding) { throw 'Application failed to stay responsive.' }
  Write-Host "caisse.bzh $version opened a responsive window."
} finally {
  if ($app -and !$app.HasExited) {
    $null = $app.CloseMainWindow()
    if (!$app.WaitForExit(10000)) { $app.Kill($true) }
  }
  if (Test-Path $uninstall) {
    $result = Start-Process $uninstall -ArgumentList '/S' -Wait -PassThru
    if ($result.ExitCode -ne 0 -or (Test-Path $exe)) { throw 'NSIS uninstall failed.' }
  }
}
