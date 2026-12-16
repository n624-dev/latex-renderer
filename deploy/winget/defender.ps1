# Run in Windows PowerShell for the native Defender module on both runner architectures.
param(
    [ValidateSet('Prepare', 'Scan', 'History')][Parameter(Mandatory)][string]$Action,
    [string]$Target
)
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GITHUB_ACTIONS -ne 'true') {
    throw 'Defender checks require a disposable hosted runner'
}
$log = Join-Path $env:N624_DIAG_DIR 'package-scan.log'
function Write-ProgressLine([string]$Message) {
    $line = "$(Get-Date -Format o) $Message"
    Add-Content -LiteralPath $log -Value $line -Encoding UTF8
    Write-Output $line
}
$platform = Join-Path $env:ProgramData 'Microsoft\Windows Defender\Platform'
$scanner = Get-ChildItem -LiteralPath $platform -Directory |
    Sort-Object Name -Descending | ForEach-Object { Join-Path $_.FullName 'MpCmdRun.exe' } |
    Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (!$scanner) { $scanner = Join-Path $env:ProgramFiles 'Windows Defender\MpCmdRun.exe' }

if ($Action -eq 'Prepare') {
    $before = Get-MpComputerStatus
    Write-ProgressLine "DEFENDER_SIGNATURES before=$($before.AntivirusSignatureVersion)"
    $update = Start-Process -FilePath $scanner -ArgumentList '-SignatureUpdate','-MMPC' -NoNewWindow -PassThru
    try {
        $null = $update.Handle
        if (!$update.WaitForExit(120000)) {
            $update.Kill()
            throw 'Defender signature update timed out'
        }
        $update.WaitForExit()
        $after = Get-MpComputerStatus
        Write-ProgressLine "DEFENDER_SIGNATURES update_exit=$($update.ExitCode) after=$($after.AntivirusSignatureVersion)"
        if ($update.ExitCode -ne 0 -or !$after.AntivirusSignatureVersion -or $after.DefenderSignaturesOutOfDate) {
            throw 'Defender signature update failed or signatures are stale'
        }
    } finally { $update.Dispose() }
    $prefs = Get-MpPreference
    if ($prefs.ExclusionPath) { Remove-MpPreference -ExclusionPath $prefs.ExclusionPath }
    if ($prefs.ExclusionExtension) { Remove-MpPreference -ExclusionExtension $prefs.ExclusionExtension }
    if ($prefs.ExclusionProcess) { Remove-MpPreference -ExclusionProcess $prefs.ExclusionProcess }
    Set-MpPreference -DisableArchiveScanning $false -DisableScriptScanning $false -MAPSReporting 2 -SubmitSamplesConsent 2 -PUAProtection 1
    if (!(Get-MpComputerStatus).RealTimeProtectionEnabled) {
        Set-MpPreference -DisableRealtimeMonitoring $false -DisableIOAVProtection $false
        # The service can take time to apply the preference on a newly provisioned runner.
        $wait = [Diagnostics.Stopwatch]::StartNew()
        do {
            $state = Get-MpComputerStatus
            $preference = Get-MpPreference
            Write-ProgressLine "DEFENDER_READY_CHECK elapsed_s=$([int]$wait.Elapsed.TotalSeconds) realtime=$($state.RealTimeProtectionEnabled) on_access=$($state.OnAccessProtectionEnabled) disabled=$($preference.DisableRealtimeMonitoring) mode=$($state.AMRunningMode) tamper=$($state.IsTamperProtected)"
            if ($state.RealTimeProtectionEnabled) { break }
            Start-Sleep -Seconds 5
        } while ($wait.Elapsed.TotalSeconds -lt 120)
    }
}
$status = Get-MpComputerStatus
$prefs = Get-MpPreference
if (!$status.AntivirusEnabled -or !$status.RealTimeProtectionEnabled -or $prefs.DisableArchiveScanning -or
    $prefs.ExclusionPath -or $prefs.ExclusionExtension -or $prefs.ExclusionProcess) {
    Write-ProgressLine "DEFENDER_NOT_READY antivirus=$($status.AntivirusEnabled) realtime=$($status.RealTimeProtectionEnabled) archive_disabled=$($prefs.DisableArchiveScanning) exclusions=$([bool]($prefs.ExclusionPath -or $prefs.ExclusionExtension -or $prefs.ExclusionProcess))"
    if (!$status.RealTimeProtectionEnabled) { throw 'Defender real-time protection is not active' }
    throw 'Defender protection or exclusion settings could not be verified'
}
if ($Action -eq 'Scan') {
    $item = Get-Item -LiteralPath $Target -Force
    Write-ProgressLine "DEFENDER_TARGETED_SCAN_START target=$Target"
    & $scanner -Scan -ScanType 3 -File $item.FullName -DisableRemediation | ForEach-Object { Write-ProgressLine $_ }
    $code = $LASTEXITCODE
    Write-ProgressLine "DEFENDER_TARGETED_SCAN_END target=$Target exit=$code"
    if ($code -ne 0) { throw "Defender detection or scan failure for $Target (exit $code)" }
}
if ($Action -eq 'History') {
    # Include remediated threats and transient WinGet staging paths, even if the file is gone.
    $start = [DateTimeOffset]::Parse($env:N624_CHECK_STARTED).LocalDateTime
    $detections = @(Get-MpThreatDetection | Where-Object {
        $_.InitialDetectionTime -ge $start -or $_.LastThreatStatusChangeTime -ge $start
    })
    try {
        $events = @(Get-WinEvent -FilterHashtable @{
            LogName = 'Microsoft-Windows-Windows Defender/Operational'
            StartTime = $start
            Id = 1006,1007,1008,1116,1117,1118,1119,1121
        } -ErrorAction Stop)
    } catch {
        if ($_.FullyQualifiedErrorId -notlike 'NoMatchingEventsFound,*') { throw }
        $events = @()
    }
    Write-ProgressLine "DEFENDER_HISTORY detections=$($detections.Count) events=$($events.Count)"
    if ($detections.Count -or $events.Count) { throw 'Defender detected or acted on a threat during package verification' }
}
