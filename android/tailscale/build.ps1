param(
    [string]$Targets = 'android/arm64,android/arm,android/amd64',
    [string]$NdkPath = $env:ANDROID_NDK_HOME
)

$ErrorActionPreference = 'Stop'

$mobileVersion = 'v0.0.0-20261117202452-47699113848a'
$ndkVersion = '27.3.13750724'
$goVersion = (Select-String -LiteralPath (Join-Path $PSScriptRoot 'go.mod') -Pattern '^go ([0-9.]+)$').Matches[0].Groups[1].Value
$bridgeOutput = Join-Path $PSScriptRoot '../app/libs'
New-Item -ItemType Directory -Force -Path $bridgeOutput | Out-Null
$bridgeOutput = (Resolve-Path -LiteralPath $bridgeOutput).Path

if (!$NdkPath) {
    $sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } elseif ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT }
    else { Join-Path $env:LOCALAPPDATA 'Android/Sdk' }
    $NdkPath = @((Join-Path $sdk "ndk/$ndkVersion"), (Join-Path $sdk 'ndk/android-ndk-r27d')) |
        Where-Object { Test-Path -LiteralPath (Join-Path $_ 'source.properties') } |
        Select-Object -First 1
}
if (!$NdkPath -or !(Select-String -LiteralPath (Join-Path $NdkPath 'source.properties') -Pattern "^Pkg.Revision\s*=\s*$([regex]::Escape($ndkVersion))$" -Quiet)) {
    throw "Android NDK $ndkVersion is required. Pass -NdkPath or set ANDROID_NDK_HOME."
}

$originalPath = $env:Path
$priorNdk = $env:ANDROID_NDK_HOME
$priorGo = $env:GOTOOLCHAIN
Push-Location -LiteralPath $PSScriptRoot
try {
    $env:ANDROID_NDK_HOME = (Resolve-Path -LiteralPath $NdkPath).Path
    $env:GOTOOLCHAIN = "go$goVersion"
    $mobileBin = Join-Path (go env GOPATH) 'bin'
    if ($LASTEXITCODE -ne 0) { throw "Go $goVersion is required." }
    if ($env:GOBIN) { $mobileBin = $env:GOBIN }
    $env:Path = "$mobileBin;$originalPath"
    if ($env:JAVA_HOME) {
        $jdkBin = Join-Path $env:JAVA_HOME 'bin'
        if (Test-Path -LiteralPath (Join-Path $jdkBin 'javac.exe')) { $env:Path = "$jdkBin;$env:Path" }
    }
    if (!(Get-Command javac -ErrorAction SilentlyContinue)) {
        throw 'Set JAVA_HOME to a JDK with javac before building the Android bridge.'
    }
    go install "golang.org/x/mobile/cmd/gomobile@$mobileVersion" "golang.org/x/mobile/cmd/gobind@$mobileVersion"
    if ($LASTEXITCODE -ne 0) { throw 'Could not install Android Go binding tools.' }
    $bindOptions = @(
        'bind', "-target=$Targets", '-androidapi', '26', '-javapkg', 'local.dsh',
        '-trimpath', '-tags=ts_omit_logtail', '-ldflags=-s -w -linkmode=external -extldflags=-Wl,-z,max-page-size=16384'
    )
    gomobile @bindOptions -o (Join-Path $bridgeOutput 'dsh-tailnet.aar') .
    if ($LASTEXITCODE -ne 0) { throw 'Could not build the Android Tailscale library.' }
} finally {
    Pop-Location
    $env:Path = $originalPath
    $env:ANDROID_NDK_HOME = $priorNdk
    $env:GOTOOLCHAIN = $priorGo
}
