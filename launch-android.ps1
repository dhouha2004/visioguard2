param(
    [string]$AvdName = "Visio_Pixel",
    [switch]$SkipBackend,
    [switch]$SkipInstall
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$StartScript = Join-Path $RootDir "start.ps1"
$ExpoCli = Join-Path $RootDir "node_modules\.bin\expo.cmd"
$AndroidProjectDir = Join-Path $RootDir "android"
$AndroidLocalProperties = Join-Path $AndroidProjectDir "local.properties"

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

    throw "Android SDK not found. Expected platform-tools\adb.exe under a known SDK path."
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

    throw "Java Development Kit not found. Install a JDK (not only a JRE) or set JAVA_HOME to a valid JDK."
}

function Initialize-JavaToolchain {
    $javaHome = Resolve-JavaHome
    $env:JAVA_HOME = $javaHome
    $javaBin = Join-Path $javaHome "bin"

    if (-not ($env:Path -split ';' | Where-Object { $_ -eq $javaBin })) {
        $env:Path = "$javaBin;$env:Path"
    }

    return $javaHome
}

function Initialize-AndroidToolchain {
    $sdkRoot = Resolve-AndroidSdkRoot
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

    $escapedSdkRoot = $sdkRoot.Replace('\', '\\').Replace(':', '\:')
    Set-Content -Path $AndroidLocalProperties -Value "sdk.dir=$escapedSdkRoot" -Encoding ASCII

    return @{
        Root = $sdkRoot
        Adb = Join-Path $sdkRoot "platform-tools\adb.exe"
        Emulator = Join-Path $sdkRoot "emulator\emulator.exe"
    }
}

function Get-ConnectedDeviceLines {
    param(
        [string]$AdbPath
    )

    $adbOutput = & $AdbPath devices
    return $adbOutput |
        Select-Object -Skip 1 |
        Where-Object { $_ -match '\bdevice$' }
}

function Resolve-AvdName {
    param(
        [string]$PreferredName
    )

    $avdDir = Join-Path $env:USERPROFILE ".android\avd"
    $preferredIni = Join-Path $avdDir "$PreferredName.ini"
    if (Test-Path $preferredIni) {
        return $PreferredName
    }

    $firstIni = Get-ChildItem $avdDir -Filter "*.ini" -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $firstIni) {
        throw "No Android AVD found in $avdDir."
    }

    return [System.IO.Path]::GetFileNameWithoutExtension($firstIni.Name)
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

function Resolve-ExpoPort {
    foreach ($port in 8081..8090) {
        if (-not (Test-PortInUse -Port $port)) {
            return $port
        }
    }

    throw "No free Expo port found between 8081 and 8090."
}

function Wait-For-AndroidDevice {
    param(
        [string]$AdbPath,
        [int]$TimeoutSeconds = 240
    )

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        $deviceLines = Get-ConnectedDeviceLines -AdbPath $AdbPath
        if ($deviceLines) {
            foreach ($line in $deviceLines) {
                $deviceId = ($line -split '\s+')[0]
                try {
                    $bootCompleted = (& $AdbPath -s $deviceId shell getprop sys.boot_completed 2>$null).Trim()
                    if ($bootCompleted -eq "1") {
                        return $deviceId
                    }
                }
                catch {
                    # Wait for the device to finish booting.
                }
            }
        }

        Start-Sleep -Seconds 5
    }

    throw "Timed out waiting for an Android device or emulator to become ready."
}

if (-not (Test-Path $ExpoCli)) {
    throw "Local Expo CLI not found at $ExpoCli."
}

$javaHome = Initialize-JavaToolchain
Write-Host "Java JDK resolved at: $javaHome"

$android = Initialize-AndroidToolchain
Write-Host "Android SDK resolved at: $($android.Root)"

if (-not $SkipBackend) {
    $startArgs = @(
        "-ExecutionPolicy", "Bypass",
        "-File", $StartScript,
        "-BackendOnly"
    )

    if ($SkipInstall) {
        $startArgs += "-SkipInstall"
    }

    Start-Process powershell.exe -ArgumentList $startArgs
    Start-Sleep -Seconds 2
}

$deviceLines = Get-ConnectedDeviceLines -AdbPath $android.Adb
if (-not $deviceLines) {
    if (-not (Test-Path $android.Emulator)) {
        throw "Android emulator not found at $($android.Emulator). Connect a physical device or install the emulator."
    }

    $resolvedAvdName = Resolve-AvdName -PreferredName $AvdName
    Write-Host "Starting Android emulator: $resolvedAvdName"
    Start-Process -FilePath $android.Emulator -ArgumentList @(
        "-avd", $resolvedAvdName,
        "-no-snapshot-load",
        "-gpu", "swiftshader_indirect"
    )
    $deviceId = Wait-For-AndroidDevice -AdbPath $android.Adb
    Write-Host "Android device ready: $deviceId"
}
else {
    Write-Host "Using connected Android device."
}

$expoPort = Resolve-ExpoPort
$env:EXPO_DEV_SERVER_PORT = [string]$expoPort
$env:RCT_METRO_PORT = [string]$expoPort
Write-Host "Using Expo dev server port: $expoPort"

Push-Location $RootDir
try {
    & $ExpoCli run:android --port $expoPort
}
finally {
    Pop-Location
}
