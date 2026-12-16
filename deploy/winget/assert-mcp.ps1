function Assert-Mcp {
    param([string]$Launcher)
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    if ($Launcher.EndsWith('.cmd', [StringComparison]::OrdinalIgnoreCase)) {
        if ($Launcher -match '["%\r\n]') { throw 'Unexpected MCP fixture path.' }
        $info.FileName = $env:ComSpec
        $info.Arguments = '/d /s /c ""' + $Launcher + '""'
    } else {
        $info.FileName = $Launcher
    }
    $process = [Diagnostics.Process]::Start($info)
    $stderr = $process.StandardError.ReadToEndAsync()
    try {
        $process.StandardInput.WriteLine('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"winget-acceptance","version":"1"}}}')
        $process.StandardInput.Flush()
        $reply = $process.StandardOutput.ReadLineAsync()
        # Cold starts on hosted Windows arm64 runners can exceed 15 seconds.
        if (!$reply.Wait(60000) -or !$reply.Result) {
            $process.StandardInput.Close()
            if (!$process.WaitForExit(10000)) { $process.Kill($true) }
            $diagnostic = if ($stderr.Wait(5000)) { $stderr.Result.Trim() } else { '' }
            if ($diagnostic.Length -gt 4000) { $diagnostic = $diagnostic.Substring($diagnostic.Length - 4000) }
            throw ('MCP initialization did not return a response.' + $(if ($diagnostic) { [Environment]::NewLine + 'MCP stderr:' + [Environment]::NewLine + $diagnostic } else { '' }))
        }
        $data = $reply.Result | ConvertFrom-Json
        if ($data.id -ne 1 -or !$data.result.serverInfo.name) { throw 'MCP initialization returned an unexpected response.' }
    } finally {
        $process.StandardInput.Close()
        if (!$process.WaitForExit(10000)) { $process.Kill($true) }
        $process.Dispose()
    }
}
