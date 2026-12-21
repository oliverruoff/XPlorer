$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$env:XPLORER_BACKEND = 'simulator'
npm start
exit $LASTEXITCODE
