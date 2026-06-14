param(
    [switch]$Clean,
    [switch]$Install,
    [string]$DeviceId
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$AndroidProjectDir = Join-Path $RootDir "android"
$AndroidLocalProperties = Join-Path $AndroidProjectDir "local.properties"
$ReleaseApkDir = Join-Path $AndroidProjectDir "app\build\outputs\apk\release"
$BuildScratchRoot = Join-Path ([System.IO.Path]::GetTempPath()) "visioguard-android-release"
$BuildSessionId = [System.Guid]::NewGuid().ToString("N")
$GradleUserHome = Join-Path $BuildScratchRoot "gradle-home-$BuildSessionId"
$GradleProjectCacheDir = Join-Path $BuildScratchRoot "project-cache-$BuildSessionId"
$KotlinPersistentDir = Join-Path $BuildScratchRoot "kotlin-persistent-$BuildSessionId"

function Resolve-AndroidSdkRoot {
    $candidates = @(
        $env:ANDROID_HOME,
        $env:ANDROID_SDK_ROOT,
        "C:\Users\sstech\AppData\Local\Android\Sdk",
        "C:\Program Files (x86)\Android\android-sdk"
    ) | Where-Object { $_ }

    foreach ($candidate in $candidates | Select-Object -Unique) {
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
    }
}

function Get-ConnectedDeviceIds {
    param(
        [string]$AdbPath
    )

    $adbOutput = & $AdbPath devices
    return $adbOutput |
        Select-Object -Skip 1 |
        Where-Object { $_ -match '\bdevice$' } |
        ForEach-Object { ($_ -split '\s+')[0] }
}

function Resolve-ReleaseApkPath {
    if (-not (Test-Path $ReleaseApkDir)) {
        return $null
    }

    $preferredApk = Join-Path $ReleaseApkDir "app-release.apk"
    if (Test-Path $preferredApk) {
        return $preferredApk
    }

    return Get-ChildItem -Path $ReleaseApkDir -Filter "*.apk" -File -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1 -ExpandProperty FullName
}

function Convert-ToCMakePath {
    param(
        [string]$Path
    )

    return $Path.Replace('\', '/')
}

function Resolve-FreeDriveLetter {
    $usedLetters = Get-PSDrive -PSProvider FileSystem | ForEach-Object { $_.Name.ToUpperInvariant() }

    foreach ($candidate in @("X", "Y", "Z", "W", "V", "U", "T")) {
        if ($usedLetters -notcontains $candidate) {
            return $candidate
        }
    }

    throw "No free drive letter available for the short-path Android build."
}

function Mount-ShortBuildDrive {
    param(
        [string]$DriveLetter,
        [string]$TargetPath
    )

    & subst.exe "${DriveLetter}:" $TargetPath | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to map drive ${DriveLetter}: to $TargetPath."
    }

    return "${DriveLetter}:\"
}

function Remove-ShortBuildDrive {
    param(
        [string]$DriveLetter
    )

    if (-not $DriveLetter) {
        return
    }

    & subst.exe "${DriveLetter}:" /d | Out-Null
}

function Ensure-Junction {
    param(
        [string]$Path,
        [string]$Target
    )

    if (Test-Path $Path) {
        return
    }

    $parentDir = Split-Path -Parent $Path
    if ($parentDir) {
        $null = New-Item -ItemType Directory -Force -Path $parentDir
    }

    $null = New-Item -ItemType Junction -Path $Path -Target $Target
}

function Initialize-ShortModuleAliases {
    param(
        [string]$BuildRootPath
    )

    $aliasRoot = Join-Path $BuildRootPath "m"
    $aliasSpecs = @(
        @{
            Code = "as"
            Package = "node_modules\@react-native-async-storage\async-storage"
            SubPath = "android\build\generated\source\codegen\jni"
        },
        @{
            Code = "gs"
            Package = "node_modules\@react-native-google-signin\google-signin"
            SubPath = "android\build\generated\source\codegen\jni"
        },
        @{
            Code = "gh"
            Package = "node_modules\react-native-gesture-handler"
            SubPath = "android\build\generated\source\codegen\jni"
        },
        @{
            Code = "ra"
            Package = "node_modules\react-native-reanimated"
            SubPath = "android\build\generated\source\codegen\jni"
        },
        @{
            Code = "sa"
            Package = "node_modules\react-native-safe-area-context"
            SubPath = "android\src\main\jni"
        },
        @{
            Code = "sc"
            Package = "node_modules\react-native-screens"
            SubPath = "android\src\main\jni"
        },
        @{
            Code = "sv"
            Package = "node_modules\react-native-svg"
            SubPath = "android\src\main\jni"
        },
        @{
            Code = "wk"
            Package = "node_modules\react-native-worklets"
            SubPath = "android\build\generated\source\codegen\jni"
        }
    )

    $pathMap = @()
    foreach ($spec in $aliasSpecs) {
        $packageRealPath = Join-Path $RootDir $spec.Package
        $packageBuildPath = Join-Path $BuildRootPath $spec.Package
        $packageAliasPath = Join-Path $aliasRoot $spec.Code

        Ensure-Junction -Path $packageAliasPath -Target $packageRealPath

        $pathMap += @{
            From = Convert-ToCMakePath (Join-Path $packageBuildPath $spec.SubPath)
            To = Convert-ToCMakePath (Join-Path $packageAliasPath $spec.SubPath)
        }
    }

    return $pathMap
}

function Rewrite-AutolinkingPaths {
    param(
        [string]$BuildRootPath,
        [array]$PathMap
    )

    $autolinkingFile = Join-Path $BuildRootPath "android\app\build\generated\autolinking\src\main\jni\Android-autolinking.cmake"
    if (-not (Test-Path $autolinkingFile)) {
        throw "Android autolinking CMake file not found at $autolinkingFile."
    }

    $content = Get-Content -Path $autolinkingFile -Raw
    foreach ($entry in $PathMap) {
        $content = $content.Replace($entry.From, $entry.To)
    }

    Set-Content -Path $autolinkingFile -Value $content -Encoding ASCII
}

function Initialize-IncludedBuildDirectories {
    $directories = @(
        (Join-Path $RootDir "node_modules\expo-modules-autolinking\android\expo-gradle-plugin\.kotlin\sessions"),
        (Join-Path $RootDir "node_modules\expo-modules-autolinking\android\expo-gradle-plugin\expo-autolinking-plugin\build"),
        (Join-Path $RootDir "node_modules\expo-modules-autolinking\android\expo-gradle-plugin\expo-autolinking-plugin-shared\build\kotlin\compileKotlin\classpath-snapshot"),
        (Join-Path $RootDir "node_modules\expo-modules-autolinking\android\expo-gradle-plugin\expo-autolinking-settings-plugin\build\resources\main"),
        (Join-Path $RootDir "node_modules\@react-native\gradle-plugin\.kotlin\sessions"),
        (Join-Path $RootDir "node_modules\@react-native\gradle-plugin\shared\build\kotlin\compileKotlin\classpath-snapshot"),
        (Join-Path $RootDir "node_modules\@react-native\gradle-plugin\settings-plugin\build\kotlin\compileKotlin\classpath-snapshot"),
        (Join-Path $RootDir "node_modules\@react-native\gradle-plugin\react-native-gradle-plugin\build\kotlin\compileKotlin\classpath-snapshot")
    )

    foreach ($directory in $directories) {
        $null = New-Item -ItemType Directory -Force -Path $directory
    }
}

$javaHome = Initialize-JavaToolchain
Write-Host "Java JDK resolved at: $javaHome"

$android = Initialize-AndroidToolchain
Write-Host "Android SDK resolved at: $($android.Root)"

$null = New-Item -ItemType Directory -Force -Path $GradleUserHome
$null = New-Item -ItemType Directory -Force -Path $GradleProjectCacheDir
$null = New-Item -ItemType Directory -Force -Path $KotlinPersistentDir
$env:NODE_ENV = "production"
Write-Host "Gradle user home: $GradleUserHome"
Write-Host "Gradle project cache: $GradleProjectCacheDir"
Write-Host "Kotlin persistent dir: $KotlinPersistentDir"
Write-Host "NODE_ENV: $env:NODE_ENV"

Initialize-IncludedBuildDirectories

$gradleTasks = @()
if ($Clean) {
    $gradleTasks += "clean"
}
$gradleTasks += "assembleRelease"

$gradleBaseArgs = @(
    "--no-daemon",
    "--gradle-user-home", $GradleUserHome,
    "--project-cache-dir", $GradleProjectCacheDir,
    "-Pkotlin.compiler.execution.strategy=in-process",
    "-Pkotlin.incremental=false",
    "-Pkotlin.project.persistent.dir=$KotlinPersistentDir",
    "-Dkotlin.caching.enabled=false"
) 

$buildDriveLetter = Resolve-FreeDriveLetter
$buildRoot = $null
$buildAndroidProjectDir = $null

try {
    $buildRoot = Mount-ShortBuildDrive -DriveLetter $buildDriveLetter -TargetPath $RootDir
    $buildAndroidProjectDir = Join-Path $buildRoot "android"
    $shortPathMap = Initialize-ShortModuleAliases -BuildRootPath $buildRoot

    Write-Host "Short build root: $buildRoot"

    Push-Location $buildAndroidProjectDir
    try {
        & ".\gradlew.bat" @gradleBaseArgs ":app:generateAutolinkingNewArchitectureFiles"
        Rewrite-AutolinkingPaths -BuildRootPath $buildRoot -PathMap $shortPathMap

        $gradleInvocationArgs = $gradleBaseArgs + @(
            "-x", "app:generateAutolinkingNewArchitectureFiles"
        ) + $gradleTasks

        & ".\gradlew.bat" @gradleInvocationArgs
    }
    finally {
        Pop-Location
    }
}
finally {
    Remove-ShortBuildDrive -DriveLetter $buildDriveLetter
}

$releaseApkPath = Resolve-ReleaseApkPath
if (-not $releaseApkPath) {
    throw "Release APK not found under $ReleaseApkDir after assembleRelease."
}

Write-Host "Release APK ready: $releaseApkPath"

if ($Install) {
    $deviceIds = Get-ConnectedDeviceIds -AdbPath $android.Adb
    if (-not $deviceIds) {
        throw "No Android device found via adb. Connect a phone with USB or Wireless Debugging first."
    }

    $targetDeviceId = if ($DeviceId) { $DeviceId } else { $deviceIds | Select-Object -First 1 }

    if ($deviceIds -notcontains $targetDeviceId) {
        throw "Device '$targetDeviceId' is not visible to adb."
    }

    Write-Host "Installing APK on device: $targetDeviceId"
    & $android.Adb -s $targetDeviceId install -r $releaseApkPath
}
