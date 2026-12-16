function Get-ArchiveHashes([string]$Archive) {
    $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
    $hashes = @{}
    try {
        foreach ($entry in $zip.Entries) {
            if (!$entry.Name) { continue }
            $stream = $entry.Open()
            try {
                $hashes.Add($entry.FullName, (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash)
            } finally { $stream.Dispose() }
        }
    } finally { $zip.Dispose() }
    if (!$hashes.Count) { throw 'Empty package' }
    return $hashes
}

function Assert-PackageTree([string]$Root, [hashtable]$Expected, [switch]$Installed) {
    $seen = 0
    foreach ($item in Get-ChildItem -LiteralPath $Root -Force -Recurse) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link: $item" }
        if ($item.PSIsContainer) { continue }
        $name = [IO.Path]::GetRelativePath($Root, $item.FullName).Replace('\', '/')
        # WinGet generates the portable index after extraction. Defender scans it with the package.
        if ($Installed -and $name -ceq 'n624-dev.n624-latex__DefaultSource.db' -and !$Expected.ContainsKey($name)) {
            Write-Output "WINGET_PORTABLE_INDEX $name"
            continue
        }
        if (!$Expected.ContainsKey($name)) { throw "Unexpected file: $name" }
        if ((Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash -ne $Expected[$name]) {
            throw "SHA-256 mismatch: $name"
        }
        $seen++
    }
    if ($seen -ne $Expected.Count) { throw "Incomplete package: $seen of $($Expected.Count) files" }
    Write-Output "PACKAGE_VERIFIED root=$Root files=$seen"
}

function Get-PackageRoot([string]$Links) {
    $root = $null
    foreach ($name in 'n624-latex.exe', 'latex-render.exe', 'latex-render-admin.exe', 'latex-renderer-mcp.exe') {
        $target = [IO.File]::ResolveLinkTarget((Join-Path $Links $name), $true)
        if (!$target -or !$target.Exists) { throw "Missing WinGet link target: $name" }
        if (!$root) { $root = $target.DirectoryName }
        if ($target.FullName -ne (Join-Path $root $name)) { throw "Unexpected WinGet link target: $name" }
    }
    return $root
}
