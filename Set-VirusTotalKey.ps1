param()

$ErrorActionPreference = 'Stop'
$localAppData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
if (!$localAppData) { throw 'The Windows user data folder is unavailable.' }
$keyDir = Join-Path $localAppData 'KKudroK'
$keyPath = Join-Path $keyDir 'virustotal-key.dpapi'

$key = Read-Host 'VirusTotal API key (saved for this Windows user)' -AsSecureString
try {
    if ($key.Length -eq 0) { throw 'No VirusTotal API key entered.' }
    Add-Type -AssemblyName System.Security
    $buffer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($key)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes([Runtime.InteropServices.Marshal]::PtrToStringBSTR($buffer))
        try {
            $protected = [Security.Cryptography.ProtectedData]::Protect(
                $bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
        } finally {
            [Array]::Clear($bytes, 0, $bytes.Length)
        }
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($buffer)
    }
    New-Item -ItemType Directory -Path $keyDir -Force | Out-Null
    $temporary = Join-Path $keyDir ([IO.Path]::GetRandomFileName())
    try {
        [IO.File]::WriteAllBytes($temporary, $protected)
        Move-Item -LiteralPath $temporary -Destination $keyPath -Force
    } finally {
        if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force }
    }
    Write-Host 'VirusTotal API key saved for the current Windows user.'
} finally {
    $key.Dispose()
}
