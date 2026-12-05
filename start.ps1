# Programa de Estudo Musical: installs what is missing, builds the UI and starts the app at http://localhost:8000
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
# The venv lives in a short path: PyTorch has file paths longer than Windows' 260-char limit.
$venv = Join-Path $env:USERPROFILE '.ai-tab-studio\venv'
$py = Join-Path $venv 'Scripts\python.exe'

if (-not (Test-Path $py)) {
    Write-Host 'Criando ambiente Python...'
    python -m venv $venv
    & $py -m pip install -r (Join-Path $root 'backend\requirements.txt')
    & $py -m pip install --no-deps demucs
}

$dist = Join-Path $root 'frontend\dist\index.html'
if (-not (Test-Path $dist) -or $args -contains '--rebuild') {
    Write-Host 'Compilando a interface...'
    Push-Location (Join-Path $root 'frontend')
    if (-not (Test-Path 'node_modules')) { npm install }
    npm run build
    Pop-Location
}

Write-Host 'Programa de Estudo Musical em http://localhost:8000'
Start-Process 'http://localhost:8000'
Push-Location (Join-Path $root 'backend')
& $py -m uvicorn app.main:app --port 8000
Pop-Location
