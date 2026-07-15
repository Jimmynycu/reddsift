[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$workspace = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$state = Join-Path $workspace '.test-state\control-plane'
$directories = @(
    $state,
    (Join-Path $state 'home'),
    (Join-Path $state 'appdata'),
    (Join-Path $state 'localappdata'),
    (Join-Path $state 'temp'),
    (Join-Path $state 'npm')
)
New-Item -ItemType Directory -Force -Path $directories | Out-Null

$env:HOME = Join-Path $state 'home'
$env:USERPROFILE = $env:HOME
$env:APPDATA = Join-Path $state 'appdata'
$env:LOCALAPPDATA = Join-Path $state 'localappdata'
$env:TEMP = Join-Path $state 'temp'
$env:TMP = $env:TEMP
$env:npm_config_cache = Join-Path $state 'npm'
$env:XDG_CACHE_HOME = Join-Path $state 'xdg-cache'
$env:XDG_CONFIG_HOME = Join-Path $state 'xdg-config'
$env:XDG_DATA_HOME = Join-Path $state 'xdg-data'

Write-Host 'Testing the frontend, same-origin API, shared rules, and production Worker...'
Push-Location (Join-Path $workspace 'web-preview')
try {
    & npm test
    if ($LASTEXITCODE -ne 0) { throw "web-preview tests failed with exit code $LASTEXITCODE" }
}
finally {
    Pop-Location
}

Write-Host 'Testing the Reddit-hosted Devvit adapter and relay runtime...'
Push-Location (Join-Path $workspace 'devvit')
try {
    & npm test
    if ($LASTEXITCODE -ne 0) { throw "Devvit tests failed with exit code $LASTEXITCODE" }
}
finally {
    Pop-Location
}

Write-Host 'Community Relay control-plane verification passed.'
