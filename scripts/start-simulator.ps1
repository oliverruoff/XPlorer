$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
if (-not $env:XPLORER_TOKEN) {
    $env:XPLORER_TOKEN = [guid]::NewGuid().ToString('N')
    Write-Host "Local access token: $env:XPLORER_TOKEN"
}
$env:XPLORER_BACKEND = 'simulator'
npm start
exit $LASTEXITCODE
