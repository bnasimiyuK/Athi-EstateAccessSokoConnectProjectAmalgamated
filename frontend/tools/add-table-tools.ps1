<#
Adds the shared table controls script to HTML pages under frontend.
Run from the frontend folder:
  powershell -ExecutionPolicy Bypass -File .\tools\add-table-tools.ps1
#>

$Root = (Get-Location).Path
$ScriptPath = Join-Path $Root "js\table-tools.js"
$Tag = '<script src="js/table-tools.js?v=1"></script>'
$Backup = Join-Path $Root "_backup_table_tools"
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

if (-not (Test-Path $ScriptPath)) {
  Write-Host "js\table-tools.js not found. Create that file first." -ForegroundColor Red
  exit 1
}

$Exclude = @(
  "login.html",
  "register.html",
  "forgot-password.html",
  "reset-password.html",
  "change-password.html",
  "social-callback.html"
)

$Files = Get-ChildItem -Path $Root -Filter "*.html" -File -Recurse |
  Where-Object {
    $_.FullName -notlike "$Backup*" -and
    $Exclude -notcontains $_.Name
  }

$Added = 0
$Skipped = 0

foreach ($File in $Files) {
  $Text = [System.IO.File]::ReadAllText(
    $File.FullName,
    [System.Text.Encoding]::UTF8
  )

  if ($Text -match "table-tools\.js") {
    Write-Host "skip   $($File.FullName) (already included)"
    $Skipped++
    continue
  }

  if ($Text -notmatch "</body>") {
    Write-Host "skip   $($File.FullName) (no closing body tag)" -ForegroundColor Yellow
    $Skipped++
    continue
  }

  if (-not (Test-Path $Backup)) {
    New-Item -ItemType Directory -Path $Backup | Out-Null
  }

  $RelativePath = $File.FullName.Substring($Root.Length).TrimStart("\")
  $BackupPath = Join-Path $Backup $RelativePath
  $BackupDir = Split-Path $BackupPath -Parent

  if (-not (Test-Path $BackupDir)) {
    New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null
  }

  Copy-Item $File.FullName $BackupPath -Force

  $Index = $Text.LastIndexOf("</body>")
  $Text = $Text.Substring(0, $Index) +
    $Tag + "`r`n" +
    $Text.Substring($Index)

  [System.IO.File]::WriteAllText($File.FullName, $Text, $Utf8NoBom)

  Write-Host "added  $RelativePath" -ForegroundColor Green
  $Added++
}

Write-Host ""
Write-Host "Done. Added to $Added page(s); skipped $Skipped."
Write-Host "Backups: $Backup"