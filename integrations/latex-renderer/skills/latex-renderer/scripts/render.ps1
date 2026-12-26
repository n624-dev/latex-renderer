param(
  [Parameter(Mandatory = $true, Position = 0)]
  [string] $Project,
  [Parameter(Position = 1)]
  [string] $Entrypoint
)
$ErrorActionPreference = 'Stop'
$cli = if (Get-Command n624-latex -ErrorAction SilentlyContinue) { 'n624-latex' } else { 'latex-render' }
if ($Entrypoint) {
  & $cli render $Project --entrypoint $Entrypoint
} else {
  & $cli render $Project
}
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
