param(
    [string]$Version = "1.0.0",
    [switch]$Force,
    [switch]$SkipUiBuild
)

$ErrorActionPreference = "Stop"

$cleanVersion = $Version.TrimStart("v", "V")
if ($cleanVersion -notmatch '^\d+\.\d+\.\d+$') {
    throw "Version must be in semver format (e.g. 1.0.0 or v1.0.0). Received: $Version"
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$hostProject = Join-Path $repoRoot "host\Studio10.Host\Studio10.Host.csproj"
$installerProject = Join-Path $repoRoot "installer\Studio10.Installer\Studio10.Installer.csproj"
$blenderRoot = Join-Path $repoRoot "engine\blender"
$workerScript = Join-Path $repoRoot "engine\worker_server.py"
$uiRoot = Join-Path $repoRoot "host\Studio10.Host\wwwroot"
$presetFile = Join-Path $repoRoot "host\Studio10.Host\Presets\studio_presets.json"
$outputRoot = Join-Path $repoRoot "dist"
$outputExeName = "Studio10-Setup-$cleanVersion.exe"
$outputExe = Join-Path $outputRoot $outputExeName
$checksumFile = Join-Path $outputRoot "$outputExeName.sha256"

foreach ($requiredPath in @($hostProject, $installerProject, (Join-Path $blenderRoot "blender.exe"), $workerScript, (Join-Path $uiRoot "index.html"), $presetFile)) {
    if (-not (Test-Path -LiteralPath $requiredPath -PathType Leaf)) {
        throw "Required packaging input is missing: $requiredPath"
    }
}
if (Test-Path -LiteralPath $outputExe) {
    if ($Force) {
        Remove-Item -LiteralPath $outputExe -Force
    }
    else {
        throw "The installer output already exists (pass -Force to overwrite): $outputExe"
    }
}

if (-not $SkipUiBuild) {
    Write-Host "Building the Web UI..."
    & npm run build --prefix (Join-Path $repoRoot "ui")
    if ($LASTEXITCODE -ne 0) {
        throw "The Web UI build failed with exit code $LASTEXITCODE."
    }
}

$buildRoot = Join-Path $repoRoot ("installer\Studio10.Installer\obj\setup-build-" + [guid]::NewGuid().ToString("N"))
$appPublishDir = Join-Path $buildRoot "app"
$installerStageDir = Join-Path $buildRoot "installer"
$payloadZip = Join-Path $buildRoot "install-payload.zip"
New-Item -ItemType Directory -Path $appPublishDir, $installerStageDir -Force | Out-Null
Add-Type -AssemblyName System.IO.Compression

try {
    Write-Host "Publishing Studio10 app + self-contained .NET 8 runtime (v$cleanVersion)..."
    & dotnet publish $hostProject `
        --configuration Release `
        --runtime win-x64 `
        --self-contained true `
        --output $appPublishDir `
        "-p:AssemblyName=Studio10" `
        "-p:Version=$cleanVersion" `
        "-p:FileVersion=$cleanVersion.0" `
        "-p:AssemblyVersion=$cleanVersion.0" `
        "-p:PublishSingleFile=false" `
        "-p:DebugSymbols=false" `
        "-p:DebugType=None"
    if ($LASTEXITCODE -ne 0) {
        throw "Studio10 app publish failed with exit code $LASTEXITCODE."
    }

    $payloadFiles = [System.Collections.Generic.List[object]]::new()
    $excludedExtensions = @(".pdb", ".lib", ".exp", ".ilk")

    Get-ChildItem -LiteralPath $appPublishDir -File -Recurse | ForEach-Object {
        if ($excludedExtensions -contains $_.Extension.ToLowerInvariant()) { return }
        $relative = $_.FullName.Substring($appPublishDir.Length).TrimStart("\").Replace("\", "/")
        $payloadFiles.Add([pscustomobject]@{ Source = $_.FullName; Relative = $relative })
    }

    $payloadFiles.Add([pscustomobject]@{ Source = $workerScript; Relative = "engine/worker_server.py" })

    Get-ChildItem -LiteralPath $blenderRoot -File -Recurse | ForEach-Object {
        if ($excludedExtensions -contains $_.Extension.ToLowerInvariant() -or
            $_.Name -eq "blender-launcher.exe" -or
            $_.Extension -in @(".cmd", ".bat")) {
            return
        }
        $relative = $_.FullName.Substring($blenderRoot.Length).TrimStart("\").Replace("\", "/")
        $payloadFiles.Add([pscustomobject]@{ Source = $_.FullName; Relative = "engine/blender/$relative" })
    }

    Write-Host ("Packing {0} files (.NET 8 Runtime + Studio10 + Blender 4.2 LTS) into installer payload..." -f $payloadFiles.Count)
    $archiveStream = [System.IO.File]::Open($payloadZip, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
    try {
        $archive = [System.IO.Compression.ZipArchive]::new($archiveStream, [System.IO.Compression.ZipArchiveMode]::Create, $false)
        try {
            foreach ($file in $payloadFiles) {
                $entry = $archive.CreateEntry($file.Relative, [System.IO.Compression.CompressionLevel]::Optimal)
                $inputStream = [System.IO.File]::OpenRead($file.Source)
                try {
                    $entryStream = $entry.Open()
                    try {
                        $inputStream.CopyTo($entryStream)
                    }
                    finally {
                        $entryStream.Dispose()
                    }
                }
                finally {
                    $inputStream.Dispose()
                }
            }
        }
        finally {
            $archive.Dispose()
        }
    }
    finally {
        $archiveStream.Dispose()
    }

    Write-Host "Building self-contained Windows Installer ($outputExeName)..."
    & dotnet publish $installerProject `
        --configuration Release `
        --runtime win-x64 `
        --self-contained true `
        --output $installerStageDir `
        "-p:AssemblyName=Studio10-Setup" `
        "-p:Version=$cleanVersion" `
        "-p:FileVersion=$cleanVersion.0" `
        "-p:AssemblyVersion=$cleanVersion.0" `
        "-p:InstallerPayloadPath=$payloadZip" `
        "-p:PublishSingleFile=true" `
        "-p:IncludeNativeLibrariesForSelfExtract=true" `
        "-p:IncludeAllContentForSelfExtract=true" `
        "-p:EnableCompressionInSingleFile=true" `
        "-p:DebugSymbols=false" `
        "-p:DebugType=None" `
        "-p:PublishTrimmed=false"
    if ($LASTEXITCODE -ne 0) {
        throw "Installer publish failed with exit code $LASTEXITCODE."
    }

    $stagedInstaller = Join-Path $installerStageDir "Studio10-Setup.exe"
    if (-not (Test-Path -LiteralPath $stagedInstaller -PathType Leaf)) {
        throw "Installer publish completed but expected EXE was not found: $stagedInstaller"
    }

    if (-not (Test-Path -LiteralPath $outputRoot)) {
        New-Item -ItemType Directory -Path $outputRoot | Out-Null
    }
    Move-Item -LiteralPath $stagedInstaller -Destination $outputExe -Force

    $exe = Get-Item -LiteralPath $outputExe
    $sha256 = (Get-FileHash -LiteralPath $outputExe -Algorithm SHA256).Hash.ToLowerInvariant()
    Set-Content -LiteralPath $checksumFile -Value "$sha256  $outputExeName" -Encoding Ascii -NoNewline
    Write-Host ("Created {0} ({1:N1} MB)" -f $exe.FullName, ($exe.Length / 1MB))
    Write-Host ("SHA-256: {0} -> {1}" -f $sha256, $checksumFile)
}
finally {
    if (Test-Path -LiteralPath $buildRoot) {
        Remove-Item -LiteralPath $buildRoot -Recurse -Force
    }
}
