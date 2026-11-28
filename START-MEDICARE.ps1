$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
$Backend = Join-Path $Root 'backend'
$BackendEntry = Join-Path $Backend 'src\server.js'
$FrontendCandidates = @(
    (Join-Path $Root 'frontend\frontend'),
    (Join-Path $Root 'frontend')
)
$Frontend = $FrontendCandidates | Where-Object { Test-Path (Join-Path $_ 'package.json') } | Select-Object -First 1

Write-Host "`n=== MEDICARE HMS V2 STARTUP ===" -ForegroundColor Cyan

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js is not installed or not on PATH. Install Node.js, reopen PowerShell, and retry.' }
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw 'npm was not found. Install/reinstall Node.js with npm, reopen PowerShell, and retry.' }
if (-not (Test-Path (Join-Path $Backend 'package.json'))) { throw "Backend package.json not found: $Backend" }
if (-not (Test-Path $BackendEntry)) { throw "Backend entry file not found: $BackendEntry. Expected the project's src\server.js file." }
if (-not $Frontend) { throw 'React/Vite frontend package.json was not found in frontend\frontend or frontend.' }
if (-not (Test-Path (Join-Path $Backend '.env'))) { throw 'backend\.env is missing. Create it from backend\.env.example and add your own database/JWT values. Never share this file.' }

Write-Host "Backend:  $BackendEntry" -ForegroundColor DarkGray
Write-Host "Frontend: $Frontend" -ForegroundColor DarkGray

Write-Host "`n[1/4] Checking backend dependencies..." -ForegroundColor Yellow
Push-Location $Backend
try {
    if (-not (Test-Path (Join-Path $Backend 'node_modules'))) {
        npm install
        if ($LASTEXITCODE -ne 0) { throw 'Backend npm install failed.' }
    }
    Write-Host "`n[2/4] Generating Prisma Client (does not modify database records)..." -ForegroundColor Yellow
    npx prisma generate
    if ($LASTEXITCODE -ne 0) { throw 'Prisma Client generation failed.' }
    Write-Host "`nChecking database migration status (read-only; no migrations or resets will run)..." -ForegroundColor Yellow
    npx prisma migrate status
    if ($LASTEXITCODE -ne 0) { throw 'Database/migration status check failed. No database reset or migration was run.' }
} finally {
    Pop-Location
}

Write-Host "`n[3/4] Checking frontend dependencies..." -ForegroundColor Yellow
if (-not (Test-Path (Join-Path $Frontend 'node_modules'))) {
    Push-Location $Frontend
    try {
        npm install
        if ($LASTEXITCODE -ne 0) { throw 'Frontend npm install failed.' }
    } finally {
        Pop-Location
    }
}

Write-Host "`n[4/4] Starting backend and frontend..." -ForegroundColor Yellow
$BackendCommand = "Set-Location -LiteralPath '$Backend'; node '.\src\server.js'"
$FrontendCommand = "Set-Location -LiteralPath '$Frontend'; npm run dev -- --host 127.0.0.1"
Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', $BackendCommand)
Start-Sleep -Seconds 2
Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', $FrontendCommand)
Start-Sleep -Seconds 3
Start-Process 'http://localhost:5173'

Write-Host "`nMedicare HMS startup commands launched." -ForegroundColor Green
Write-Host 'Frontend: http://localhost:5173'
Write-Host 'Backend:  http://localhost:5000'
Write-Host 'Keep both service windows open while using the application.' -ForegroundColor Cyan
