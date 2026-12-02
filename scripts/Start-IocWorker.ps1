param(
    [string]$CaseDir,
    [string]$ResultsRoot,
    [string]$CaseId,
    [string]$IocDb,
    [string[]]$ClusterCidr = @(),
    [string[]]$AllowDomain = @(),
    [string[]]$ExcludeDomain = @(),
    [int]$ScanIntervalSeconds = 10,
    [switch]$Prepare,
    [switch]$Watch
)

$ErrorActionPreference = 'Stop'
if ($Prepare -and $Watch) { throw 'Choose Prepare or Watch.' }
if ([bool]$CaseDir -eq [bool]$ResultsRoot) { throw 'Choose CaseDir or ResultsRoot.' }
if ($ResultsRoot -and !$Prepare -and !$Watch) { throw 'Use Prepare or Watch with ResultsRoot.' }
if ($ResultsRoot -and ($CaseId -or $IocDb)) { throw 'CaseId and IocDb are only valid with CaseDir.' }
$resultDir = (Resolve-Path -LiteralPath $(if ($ResultsRoot) { $ResultsRoot } else { $CaseDir })).Path
$iocPath = if ($IocDb) { $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($IocDb) }
$repoDir = Split-Path -Parent $PSScriptRoot
$rustTarget = Join-Path (Split-Path -Parent $repoDir) 'kkudrok_GUI-build/rust'
$workerArgs = if ($ResultsRoot) { @('--results-root', $resultDir, '--scan-interval-secs', $ScanIntervalSeconds) } else { @('--case-dir', $resultDir) }
if ($CaseId) { $workerArgs += @('--case-id', $CaseId) }
if ($iocPath) { $workerArgs += @('--ioc-db', $iocPath) }
if ($Prepare) { $workerArgs += '--prepare' }
if ($Watch) { $workerArgs += '--watch' }
foreach ($cidr in $ClusterCidr) { $workerArgs += @('--cluster-cidr', $cidr) }
foreach ($domain in $AllowDomain) { $workerArgs += @('--allow-domain', $domain) }
foreach ($domain in $ExcludeDomain) { $workerArgs += @('--exclude-domain', $domain) }

Push-Location -LiteralPath $repoDir
$originalKey = $env:VIRUSTOTAL_API_KEY
try {
    cargo build --locked --manifest-path backend/ioc-worker/Cargo.toml --target-dir $rustTarget
    if ($LASTEXITCODE -ne 0) { throw 'IoC Worker build failed.' }
    if (!$Prepare -and !$env:VIRUSTOTAL_API_KEY_FILE -and !$env:VIRUSTOTAL_API_KEY) {
        $localAppData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
        $savedKey = if ($localAppData) { Join-Path $localAppData 'KKudroK/virustotal-key.dpapi' }
        if (!$savedKey -or !(Test-Path -LiteralPath $savedKey -PathType Leaf)) {
            $key = Read-Host 'VirusTotal API key (run scripts/Set-VirusTotalKey.ps1 to save it)' -AsSecureString
            if ($key.Length -eq 0) { throw 'No VirusTotal API key entered.' }
            $buffer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($key)
            try {
                $env:VIRUSTOTAL_API_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($buffer)
            } finally {
                [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($buffer)
                $key.Dispose()
            }
        }
    }
    & (Join-Path $rustTarget 'debug/rrudrok-ioc-worker.exe') @workerArgs
    if ($LASTEXITCODE -ne 0) { throw 'IoC Worker failed.' }
} finally {
    $env:VIRUSTOTAL_API_KEY = $originalKey
    Pop-Location
}
