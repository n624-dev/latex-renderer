$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
. (Join-Path $PSScriptRoot 'package-integrity.ps1')
. (Join-Path $PSScriptRoot 'assert-mcp.ps1')

function Invoke-Defender([string]$Action, [string]$Target) {
    $arguments = @('-NoProfile', '-NonInteractive', '-File', (Join-Path $PSScriptRoot 'defender.ps1'), '-Action', $Action)
    if ($Target) { $arguments += @('-Target', $Target) }
    & powershell.exe @arguments
    if ($LASTEXITCODE -ne 0) { throw "Defender $Action failed" }
}

function Test-InstalledClient([string]$Links, [string]$Version, [string]$ProfileDir) {
    $originalAppData = $env:APPDATA
    $originalOrigin = $env:LATEX_RENDER_BASE_URL
    try {
        $env:APPDATA = $ProfileDir
        $env:LATEX_RENDER_BASE_URL = 'http://127.0.0.1:49152/'
        foreach ($name in 'n624-latex', 'latex-render', 'latex-render-admin') {
            if ((& (Join-Path $Links "$name.exe") --version) -ne $Version) { throw "Unexpected version from $name" }
        }
        $cli = Join-Path $Links 'n624-latex.exe'
        $fixtureKey = "lrk_$('a' * 32)_$('A' * 43)"
        $login = $fixtureKey | & $cli setup --api-key-stdin --json | ConvertFrom-Json
        $auth = & $cli auth status --json | ConvertFrom-Json
        if (!$login.success -or !$login.result.configured -or !$auth.success -or !$auth.result.configured) {
            throw 'Failed to save or reload the fixture credential'
        }
        $files = @(Get-ChildItem -LiteralPath $ProfileDir -File -Force -Recurse)
        if (!$files.Count) { throw 'No generated profile files' }
        foreach ($file in $files) {
            if ([IO.File]::ReadAllText($file.FullName).Contains($fixtureKey)) { throw 'Plaintext fixture credential' }
        }
        Assert-Mcp (Join-Path $Links 'latex-renderer-mcp.exe')
    } finally {
        $env:APPDATA = $originalAppData
        $env:LATEX_RENDER_BASE_URL = $originalOrigin
    }
}

$env:N624_CHECK_STARTED = [DateTimeOffset]::UtcNow.ToString('o')
$null = New-Item -ItemType Directory -Force -Path $env:N624_DIAG_DIR
$version = node -p 'require("./package.json").version'
$winget = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\winget.exe'
if (!(Test-Path -LiteralPath $winget)) {
    $winget = (Get-Command winget.exe -CommandType Application | Select-Object -First 1).Source
}
$work = Join-Path $env:RUNNER_TEMP ('published-' + [guid]::NewGuid())
$manifest = Join-Path $work 'manifest'
$download = Join-Path $work 'download'
$expanded = Join-Path $work 'expanded'
$profileDir = Join-Path $work 'profile'
$null = New-Item -ItemType Directory -Path $download, $profileDir
$installer = @('--id', 'n624-dev.n624-latex', '--exact', '--version', $version, '--source', 'winget')
$installed = $false
$enabled = $false
try {
    Invoke-Defender Prepare
    node deploy/winget/published-manifest.mjs "v$version" $manifest
    $release = gh api "repos/n624-dev/latex-renderer/releases/tags/v$version" | ConvertFrom-Json
    $asset = "n624-latex-$version-windows-$env:WINGET_ARCH.zip"
    $expected = ($release.assets | Where-Object { $_.name -eq $asset }).digest
    if ($expected -notmatch '^sha256:[a-f0-9]{64}$') { throw 'Missing Stable package digest' }
    if ($env:PUBLISHED_SOURCE -eq 'manifest') {
        & $winget validate --manifest $manifest
        $installer = @('--manifest', $manifest)
        gh release download "v$version" --repo n624-dev/latex-renderer --dir $download --pattern $asset
    } elseif ($env:PUBLISHED_SOURCE -eq 'catalog') {
        & $winget source update --name winget --disable-interactivity
        & $winget download @installer --scope user --architecture $env:WINGET_ARCH --download-directory $download --skip-dependencies --disable-interactivity --accept-package-agreements --accept-source-agreements
    } else { throw 'Unknown published source' }
    $packages = @(Get-ChildItem -LiteralPath $download -Recurse -File -Filter '*.zip')
    if ($packages.Count -ne 1) { throw 'Expected exactly one ZIP' }
    $archive = $packages[0].FullName
    if ("sha256:$((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash)" -ne $expected) {
        throw 'Archive differs from the verified Stable asset'
    }
    Invoke-Defender Scan $archive
    $hashes = Get-ArchiveHashes $archive
    $hashes | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $env:N624_DIAG_DIR 'expected-sha256.json')
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, $expanded)
    Invoke-Defender Scan $expanded
    Assert-PackageTree $expanded $hashes
    if ($env:PUBLISHED_SOURCE -eq 'manifest') {
        & $winget settings --enable LocalManifestFiles
        $enabled = $true
    }
    & $winget install @installer --scope user --architecture $env:WINGET_ARCH --silent --disable-interactivity --accept-package-agreements --accept-source-agreements
    $installed = $true
    $links = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links'
    $root = Get-PackageRoot $links
    Invoke-Defender Scan $root
    Assert-PackageTree $root $hashes -Installed
    Test-InstalledClient $links $version $profileDir
    Invoke-Defender Scan $profileDir
    Assert-PackageTree $root $hashes -Installed
    Invoke-Defender History
    Write-Output 'DEFENDER_PACKAGE_VERIFIED'
} finally {
    try {
        if ($installed) { & $winget uninstall @installer --silent --disable-interactivity --accept-source-agreements }
    } finally {
        if ($enabled) { & $winget settings --disable LocalManifestFiles }
        Remove-Item -LiteralPath $work -Recurse -Force
    }
}
