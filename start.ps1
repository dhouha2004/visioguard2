param(
    [switch]$BackendOnly,
    [switch]$FrontendOnly,
    [switch]$SkipInstall
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ApiDir = Join-Path $RootDir "services\api"
$AndroidProjectDir = Join-Path $RootDir "android"
$AndroidLocalProperties = Join-Path $AndroidProjectDir "local.properties"
$ExpoCli = Join-Path $RootDir "node_modules\.bin\expo.cmd"
$VenvPython = Join-Path $ApiDir ".venv\Scripts\python.exe"
$FrontendEnvFile = Join-Path $RootDir ".env.local"
$EnvFile = Join-Path $ApiDir ".env"
$EnvExample = Join-Path $ApiDir ".env.example"

function Resolve-AndroidSdkRoot {
    $candidates = @(
        $env:ANDROID_HOME,
        $env:ANDROID_SDK_ROOT,
        "C:\Users\sstech\AppData\Local\Android\Sdk",
        "C:\Program Files (x86)\Android\android-sdk"
    ) | Where-Object { $_ }

    foreach ($candidate in $candidates) {
        $adbPath = Join-Path $candidate "platform-tools\adb.exe"
        if (Test-Path $adbPath) {
            return $candidate
        }
    }

    return $null
}

function Resolve-JavaHome {
    $candidates = @()

    if ($env:JAVA_HOME) {
        $candidates += $env:JAVA_HOME
    }

    $programFilesRoots = @(
        ${env:ProgramFiles},
        ${env:ProgramFiles(x86)},
        "C:\Program Files",
        "C:\Program Files (x86)"
    ) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique

    foreach ($root in $programFilesRoots) {
        foreach ($subdir in @(
            (Join-Path $root "Java"),
            (Join-Path $root "Eclipse Adoptium"),
            (Join-Path $root "Amazon Corretto"),
            (Join-Path $root "Microsoft")
        )) {
            if (Test-Path $subdir) {
                $candidates += Get-ChildItem -Path $subdir -Directory -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName }
            }
        }
    }

    foreach ($candidate in ($candidates | Select-Object -Unique)) {
        if ($candidate -and (Test-Path (Join-Path $candidate "bin\javac.exe"))) {
            return $candidate
        }
    }

    return $null
}

function Initialize-JavaToolchain {
    $javaHome = Resolve-JavaHome
    if (-not $javaHome) {
        return $null
    }

    $env:JAVA_HOME = $javaHome
    $javaBin = Join-Path $javaHome "bin"

    if (-not ($env:Path -split ';' | Where-Object { $_ -eq $javaBin })) {
        $env:Path = "$javaBin;$env:Path"
    }

    return $javaHome
}

function Initialize-AndroidToolchain {
    $sdkRoot = Resolve-AndroidSdkRoot
    if (-not $sdkRoot) {
        return $null
    }

    $env:ANDROID_HOME = $sdkRoot
    $env:ANDROID_SDK_ROOT = $sdkRoot

    $pathEntries = @(
        (Join-Path $sdkRoot "platform-tools"),
        (Join-Path $sdkRoot "emulator"),
        (Join-Path $sdkRoot "cmdline-tools\latest\bin"),
        (Join-Path $sdkRoot "cmdline-tools\12.0\bin"),
        (Join-Path $sdkRoot "cmdline-tools\11.0\bin")
    ) | Where-Object { Test-Path $_ }

    foreach ($entry in [System.Linq.Enumerable]::Reverse([string[]]$pathEntries)) {
        if (-not ($env:Path -split ';' | Where-Object { $_ -eq $entry })) {
            $env:Path = "$entry;$env:Path"
        }
    }

    if (Test-Path $AndroidProjectDir) {
        $escapedSdkRoot = $sdkRoot.Replace('\', '\\').Replace(':', '\:')
        $expectedLocalProperties = "sdk.dir=$escapedSdkRoot"
        $currentLocalProperties = if (Test-Path $AndroidLocalProperties) {
            (Get-Content $AndroidLocalProperties -ErrorAction SilentlyContinue | Select-Object -First 1)
        }
        else {
            $null
        }

        if ($currentLocalProperties -ne $expectedLocalProperties) {
            Set-Content -Path $AndroidLocalProperties -Value $expectedLocalProperties -Encoding ASCII
        }
    }

    return $sdkRoot
}

function Start-ProjectWindow {
    param(
        [string]$Title,
        [string]$WorkingDirectory,
        [string]$Command
    )

    $safeTitle = $Title.Replace("'", "''")
    $safeDirectory = $WorkingDirectory.Replace("'", "''")
    $safeCommand = $Command.Replace("'", "''")

    Start-Process powershell.exe -ArgumentList @(
        "-NoExit",
        "-ExecutionPolicy", "Bypass",
        "-Command",
        "& { Set-Location '$safeDirectory'; `$Host.UI.RawUI.WindowTitle = '$safeTitle'; $safeCommand }"
    )
}

function Get-FrontendApiUrlDisplay {
    if (-not (Test-Path $FrontendEnvFile)) {
        return "auto-detected from Expo dev host on port 8000"
    }

    $apiUrlLine = Get-Content $FrontendEnvFile |
        Where-Object { $_ -match '^\s*EXPO_PUBLIC_API_URL\s*=' } |
        Select-Object -First 1

    if (-not $apiUrlLine) {
        return "auto-detected from Expo dev host on port 8000"
    }

    $configuredApiUrl = ($apiUrlLine -split '=', 2)[1].Trim()
    if (-not $configuredApiUrl -or $configuredApiUrl.ToLowerInvariant() -eq "auto") {
        return "auto-detected from Expo dev host on port 8000"
    }

    return $configuredApiUrl
}

function Test-PortInUse {
    param(
        [int]$Port
    )

    try {
        return $null -ne (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop | Select-Object -First 1)
    }
    catch {
        return $false
    }
}

function Get-ExistingBackendHealth {
    try {
        return Invoke-RestMethod -Uri "http://127.0.0.1:8000/health" -Method Get -TimeoutSec 2
    }
    catch {
        return $null
    }
}

function Resolve-ExpoPort {
    foreach ($port in 8081..8090) {
        if (-not (Test-PortInUse -Port $port)) {
            return $port
        }
    }

    throw "No free Expo port found between 8081 and 8090."
}

$FrontendApiUrlDisplay = Get-FrontendApiUrlDisplay
$ExistingBackend = $null
$AndroidSdkRoot = $null
$ExpoPort = $null

if (-not $FrontendOnly) {
    $ExistingBackend = Get-ExistingBackendHealth
}

if (-not (Test-Path $ApiDir)) {
    throw "Backend folder not found: $ApiDir"
}

if (-not $BackendOnly) {
    $ExpoPort = Resolve-ExpoPort

    $JavaHome = Initialize-JavaToolchain
    if ($JavaHome) {
        Write-Host "Java JDK resolved at: $JavaHome"
    }
    else {
        Write-Warning "Java JDK not found automatically. Android builds may fail until JAVA_HOME points to a valid JDK."
    }

    $AndroidSdkRoot = Initialize-AndroidToolchain
    if ($AndroidSdkRoot) {
        Write-Host "Android SDK resolved at: $AndroidSdkRoot"
    }
    else {
        Write-Warning "Android SDK not found automatically. Android launch commands will need ANDROID_HOME or a valid SDK install."
    }
}

if (-not $FrontendOnly -and -not $ExistingBackend) {
    if (-not (Test-Path $VenvPython)) {
        Write-Host "Creating backend virtual environment..."
        Push-Location $ApiDir
        python -m venv .venv
        Pop-Location
    }

    if (-not (Test-Path $EnvFile) -and (Test-Path $EnvExample)) {
        Write-Host "Creating backend .env from .env.example..."
        Copy-Item $EnvExample $EnvFile
    }

    if (-not $SkipInstall) {
        Write-Host "Installing backend dependencies..."
        & $VenvPython -m pip install -r (Join-Path $ApiDir "requirements.txt")
    }

    Write-Host "Running backend migrations..."
    Push-Location $ApiDir
    & $VenvPython -m alembic upgrade heads
    Pop-Location
}
elseif (-not $FrontendOnly) {
    Write-Host "Backend already running on http://127.0.0.1:8000. Skipping backend setup."
}

if (-not $BackendOnly) {
    if (-not $SkipInstall -and -not (Test-Path (Join-Path $RootDir "node_modules"))) {
        Write-Host "Installing frontend dependencies..."
        Push-Location $RootDir
        npm install
        Pop-Location
    }
}

if (-not $FrontendOnly) {
    if ($ExistingBackend -and $ExistingBackend.service -eq "visioguard-api") {
        Write-Host "Backend already running on http://127.0.0.1:8000. Reusing existing instance."
    }
    elseif (Test-PortInUse -Port 8000) {
        throw "Port 8000 is already in use by another process. Stop that process or change the backend port, then try again."
    }
    else {
        Write-Host "Starting backend with LAN binding on http://0.0.0.0:8000 (reachable from your local network)."
        Start-ProjectWindow `
            -Title "VisioGuard Backend" `
            -WorkingDirectory $ApiDir `
            -Command ".\.venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload --log-level info --access-log"
    }
}

if (-not $BackendOnly) {
    if (-not (Test-Path $ExpoCli)) {
        throw "Local Expo CLI not found at $ExpoCli. Reinstall frontend dependencies and try again."
    }

    Start-ProjectWindow `
        -Title "VisioGuard Frontend" `
        -WorkingDirectory $RootDir `
        -Command "`$env:NODE_OPTIONS='--max-old-space-size=6144'; `$env:EXPO_DEV_SERVER_PORT='$ExpoPort'; `$env:RCT_METRO_PORT='$ExpoPort'; & '.\node_modules\.bin\expo.cmd' start --dev-client --port $ExpoPort"
}

Write-Host ""
Write-Host "Started VisioGuard."
Write-Host "Backend:  $FrontendApiUrlDisplay"
if ($ExpoPort) {
    Write-Host "Frontend: Expo terminal opened separately on port $ExpoPort"
}
else {
    Write-Host "Frontend: Expo terminal opened separately"
}
