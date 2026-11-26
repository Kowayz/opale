# Publie une nouvelle version d'Opale sur GitHub (Kowayz/opale).
# Usage : .\release.ps1 -Notes "Ce qui change"
# La version est celle de src-tauri\tauri.conf.json. La clé de signature reste sur le PC
# (%USERPROFILE%\.opale\opale-updater.key) : sans elle, les applis installées refuseraient la mise à jour.
param([string]$Notes = "Améliorations et corrections.", [string]$Body = "")
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$conf = Get-Content src-tauri\tauri.conf.json -Raw | ConvertFrom-Json
$ver = $conf.version
$repo = "Kowayz/opale"
$gh = Join-Path $env:ProgramFiles "GitHub CLI\gh.exe"
$env:TAURI_SIGNING_PRIVATE_KEY = Join-Path $env:USERPROFILE ".opale\opale-updater.key"
if (-not (Test-Path $env:TAURI_SIGNING_PRIVATE_KEY)) { throw "Clé de signature introuvable : $env:TAURI_SIGNING_PRIVATE_KEY" }
if (-not $env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR = Join-Path $PSScriptRoot "src-tauri\target" }
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"

Write-Host "Compilation d'Opale $ver…"
npx tauri build
if ($LASTEXITCODE -ne 0) { throw "La compilation a échoué." }

$dir = Join-Path $env:CARGO_TARGET_DIR "release\bundle\nsis"
$exe = "Opale_${ver}_x64-setup.exe"
$latest = [ordered]@{
  version = $ver
  notes = $Notes
  pub_date = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  platforms = [ordered]@{ "windows-x86_64" = [ordered]@{
    signature = (Get-Content "$dir\$exe.sig" -Raw).Trim()
    url = "https://github.com/$repo/releases/download/v$ver/$exe"
  } }
}
$json = Join-Path $dir "latest.json"
[IO.File]::WriteAllText($json, ($latest | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding($false)))

if (-not $Body) { $Body = "$Notes`n`nTélécharge **$exe** ci-dessous, ou mets à jour depuis Opale (bulle « Mettre à jour »)." }
$notesFile = Join-Path $dir "notes.md"
[IO.File]::WriteAllText($notesFile, $Body, (New-Object System.Text.UTF8Encoding($false)))

& $gh release create "v$ver" "$dir\$exe" "$dir\$exe.sig" $json --repo $repo --title "Opale $ver" --notes-file $notesFile --latest
if ($LASTEXITCODE -ne 0) { throw "La publication sur GitHub a échoué." }
Write-Host "Opale $ver publiée : https://github.com/$repo/releases/tag/v$ver"
