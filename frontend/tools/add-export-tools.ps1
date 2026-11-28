<#
  add-export-tools.ps1
  Adds the Download CSV / PDF script to every page that shows data tables.

  HOW TO RUN (PowerShell), from the frontend folder:
      cd "...\frontend"
      powershell -ExecutionPolicy Bypass -File .\tools\add-export-tools.ps1

  - Safe to run more than once: pages that already have the script are skipped.
  - Original files are copied to _backup_export_tools\ first.
  - Edit $Patterns below to add or remove pages.
#>

$Root = (Get-Location).Path
$Patterns = @(
  "admin*.html",
  "super-admin*.html",
  "billing.html",
  "dashboard.html",
  "payments.html",
  "pending.html",
  "notices.html",
  "security-visitors.html"
)
# Pages that must never get the buttons
$Exclude = @("login.html","register.html","forgot-password.html","reset-password.html","change-password.html","social-callback.html")

$Tag = '<script src="js/export-tools.js"></script>'
$Backup = Join-Path $Root "_backup_export_tools"
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

if (-not (Test-Path (Join-Path $Root "js\export-tools.js"))) {
  Write-Host "js\export-tools.js not found. Copy it into the js folder first." -ForegroundColor Red
  exit 1
}

$files = foreach ($p in $Patterns) { Get-ChildItem -Path $Root -Filter $p -File }
$files = $files | Sort-Object FullName -Unique | Where-Object { $Exclude -notcontains $_.Name }

$added = 0; $skipped = 0
foreach ($f in $files) {
  $text = [System.IO.File]::ReadAllText($f.FullName, [System.Text.Encoding]::UTF8)

  if ($text -match "export-tools\.js") { Write-Host "skip   $($f.Name) (already added)"; $skipped++; continue }
  if ($text -notmatch "</body>")       { Write-Host "skip   $($f.Name) (no </body>)" -ForegroundColor Yellow; $skipped++; continue }

  if (-not (Test-Path $Backup)) { New-Item -ItemType Directory -Path $Backup | Out-Null }
  Copy-Item $f.FullName (Join-Path $Backup $f.Name) -Force

  $idx = $text.LastIndexOf("</body>")
  $text = $text.Substring(0, $idx) + $Tag + "`r`n" + $text.Substring($idx)
  [System.IO.File]::WriteAllText($f.FullName, $text, $Utf8NoBom)
  Write-Host "added  $($f.Name)" -ForegroundColor Green
  $added++
}
Write-Host ""
Write-Host "Done. Added to $added page(s), skipped $skipped. Backups: $Backup"