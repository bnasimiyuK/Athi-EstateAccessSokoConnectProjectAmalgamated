# tools/start-public.ps1
# Starts a Cloudflare quick tunnel to the backend (port 4050), writes the public
# address to frontend/api-base.json and pushes it so the app can find the server.

$root       = Split-Path -Parent $PSScriptRoot
$cfExe      = Join-Path $PSScriptRoot "cloudflared.exe"
$log        = Join-Path $env:TEMP "cloudflared.log"

if (-not (Test-Path $cfExe)) {
  Write-Host "cloudflared.exe not found at $cfExe"
  return
}

if (Test-Path $log) { Remove-Item $log -Force }

Write-Host "Starting Cloudflare tunnel..."
Start-Process -FilePath $cfExe -ArgumentList "tunnel","--url","http://localhost:4050" `
  -RedirectStandardError $log -NoNewWindow

$url = $null
for ($i = 0; $i -lt 60 -and -not $url; $i++) {
  Start-Sleep -Seconds 1
  $text = Get-Content $log -Raw -ErrorAction SilentlyContinue
  if ($text -match 'https://[a-z0-9-]+\.trycloudflare\.com') { $url = $Matches[0] }
}

if (-not $url) {
  Write-Host "Tunnel address not found. See $log"
  return
}

$file = Join-Path $root "frontend\api-base.json"
[System.IO.File]::WriteAllText(
  $file,
  "{ `"apiBase`": `"$url`" }",
  (New-Object System.Text.UTF8Encoding($false))
)

Push-Location $root
git add frontend/api-base.json
git commit -m "Update public API address" -- frontend/api-base.json
git push
Pop-Location

Write-Host ""
Write-Host "Public API address: $url"
Write-Host "KEEP THIS WINDOW OPEN. Closing it stops the tunnel."