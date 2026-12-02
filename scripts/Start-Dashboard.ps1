param(
    [Parameter(Mandatory)][string]$CaseDir,
    [string]$CaseId,
    [string]$IocDb,
    [string]$IocWorker,
    [int]$Port = 8765,
    [string[]]$ClusterCidr = @(),
    [string[]]$PreloadCfg = @()
)

$ErrorActionPreference = 'Stop'
$resultDir = (Resolve-Path -LiteralPath $CaseDir).Path
$iocPath = if ($IocDb) { $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($IocDb) }
$repoDir = Split-Path -Parent $PSScriptRoot
$frontendDir = Join-Path $repoDir 'frontend'
$buildDir = Join-Path (Split-Path -Parent $repoDir) 'kkudrok_GUI-build'
$guiDir = Join-Path $buildDir 'dist'
$dashboardExe = Join-Path $buildDir 'rust/debug/rrudrok-dashboard.exe'
$dashboardArgs = @('--case-dir', $resultDir, '--gui-dir', $guiDir, '--port', $Port)
if ($CaseId) { $dashboardArgs += @('--case-id', $CaseId) }
if ($iocPath) { $dashboardArgs += @('--ioc-db', $iocPath) }
if ($IocWorker) { $dashboardArgs += @('--ioc-worker', (Resolve-Path -LiteralPath $IocWorker).Path) }
foreach ($cidr in $ClusterCidr) { $dashboardArgs += @('--cluster-cidr', $cidr) }
foreach ($link in $PreloadCfg) { $dashboardArgs += @('--preload-cfg', $link) }

$node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue
$cargo = Get-Command cargo.exe -CommandType Application -ErrorAction SilentlyContinue
Push-Location -LiteralPath $repoDir
try {
    if ($node -and $cargo) {
        Push-Location -LiteralPath $frontendDir
        try {
            if (!(Test-Path -LiteralPath 'node_modules/vite/bin/vite.js') -or
                !(Test-Path -LiteralPath 'node_modules/typescript/bin/tsc')) {
                throw 'Run pnpm --dir frontend install --frozen-lockfile from the repository root before starting the dashboard.'
            }
            & $node.Source node_modules/typescript/bin/tsc --noEmit
            if ($LASTEXITCODE -ne 0) { throw 'GUI API type check failed.' }
            & $node.Source node_modules/vite/bin/vite.js build
            if ($LASTEXITCODE -ne 0) { throw 'GUI build failed.' }
        } finally {
            Pop-Location
        }
        & $cargo.Source build --locked --manifest-path backend/ioc-worker/Cargo.toml
        if ($LASTEXITCODE -ne 0) { throw 'IoC Worker build failed.' }
        & $cargo.Source run --locked --manifest-path backend/dashboard-api/Cargo.toml -- @dashboardArgs
    } else {
        if (!(Test-Path -LiteralPath (Join-Path $guiDir 'index.html') -PathType Leaf) -or
            !(Test-Path -LiteralPath $dashboardExe -PathType Leaf)) {
            throw 'Prebuilt Dashboard files are missing. Add Node.js and Cargo to PATH to build the Dashboard.'
        }
        & $dashboardExe @dashboardArgs
    }
    if ($LASTEXITCODE -ne 0) { throw 'Dashboard server failed.' }
} finally {
    Pop-Location
}
