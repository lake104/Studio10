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
$project = Join-Path $repoRoot "host\Studio10.Host\Studio10.Host.csproj"
$blenderRoot = Join-Path $repoRoot "engine\blender"
$workerScript = Join-Path $repoRoot "engine\worker_server.py"
$uiRoot = Join-Path $repoRoot "host\Studio10.Host\wwwroot"
$presetFile = Join-Path $repoRoot "host\Studio10.Host\Presets\studio_presets.json"
$outputRoot = Join-Path $repoRoot "dist"
$outputExe = Join-Path $outputRoot "Studio10.exe"
$checksumFile = Join-Path $outputRoot "Studio10.exe.sha256"

foreach ($requiredPath in @($project, (Join-Path $blenderRoot "blender.exe"), $workerScript, (Join-Path $uiRoot "index.html"), $presetFile)) {
    if (-not (Test-Path -LiteralPath $requiredPath -PathType Leaf)) {
        throw "Required packaging input is missing: $requiredPath"
    }
}
if (Test-Path -LiteralPath $outputExe) {
    if ($Force) {
        Remove-Item -LiteralPath $outputExe -Force
    }
    else {
        throw "The output already exists and will not be overwritten (pass -Force to overwrite): $outputExe"
    }
}

if (-not $SkipUiBuild) {
    Write-Host "Building the Web UI..."
    & npm run build --prefix (Join-Path $repoRoot "ui")
    if ($LASTEXITCODE -ne 0) {
        throw "The Web UI build failed with exit code $LASTEXITCODE."
    }
}

$bundleFiles = [System.Collections.Generic.List[object]]::new()
$bundleFiles.Add([pscustomobject]@{
    Source = $workerScript
    Relative = "engine/worker_server.py"
})

$excludedExtensions = @(".pdb", ".lib", ".exp", ".ilk")
Get-ChildItem -LiteralPath $blenderRoot -File -Recurse | ForEach-Object {
    if ($excludedExtensions -contains $_.Extension.ToLowerInvariant() -or
        $_.Name -eq "blender-launcher.exe" -or
        $_.Extension -in @(".cmd", ".bat")) {
        return
    }

    $relative = $_.FullName.Substring($blenderRoot.Length).TrimStart("\").Replace("\", "/")
    $bundleFiles.Add([pscustomobject]@{
        Source = $_.FullName
        Relative = "engine/blender/$relative"
    })
}

Get-ChildItem -LiteralPath $uiRoot -File -Recurse | ForEach-Object {
    $relative = $_.FullName.Substring($uiRoot.Length).TrimStart("\").Replace("\", "/")
    $bundleFiles.Add([pscustomobject]@{
        Source = $_.FullName
        Relative = "wwwroot/$relative"
    })
}
$bundleFiles.Add([pscustomobject]@{
    Source = $presetFile
    Relative = "wwwroot/studio_presets.json"
})

$manifestLines = @("studio10-runtime-bundle-v1")
foreach ($file in ($bundleFiles | Sort-Object Relative)) {
    $info = Get-Item -LiteralPath $file.Source
    $manifestLines += "$($file.Relative)|$($info.Length)|$($info.LastWriteTimeUtc.Ticks)"
}
$hash = [System.Security.Cryptography.SHA256]::Create()
try {
    $manifestBytes = [System.Text.Encoding]::UTF8.GetBytes([string]::Join("`n", $manifestLines))
    $bundleId = ([System.BitConverter]::ToString($hash.ComputeHash($manifestBytes))).Replace("-", "").ToLowerInvariant()
}
finally {
    $hash.Dispose()
}

$buildRoot = Join-Path $repoRoot ("host\Studio10.Host\obj\single-exe-" + [guid]::NewGuid().ToString("N"))
$bundlePath = Join-Path $buildRoot "runtime-bundle.zip"
New-Item -ItemType Directory -Path $buildRoot -Force | Out-Null
Add-Type -AssemblyName System.IO.Compression

try {
    Write-Host "Restoring .NET win-x64 runtime dependencies..."
    & dotnet restore $project --runtime win-x64
    if ($LASTEXITCODE -ne 0) {
        throw "dotnet restore failed with exit code $LASTEXITCODE."
    }

    Write-Host ("Packing {0} runtime files..." -f $bundleFiles.Count)
    $archiveStream = [System.IO.File]::Open($bundlePath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
    try {
        $archive = [System.IO.Compression.ZipArchive]::new(
            $archiveStream,
            [System.IO.Compression.ZipArchiveMode]::Create,
            $false)
        try {
            foreach ($file in $bundleFiles) {
                $entry = $archive.CreateEntry($file.Relative, [System.IO.Compression.CompressionLevel]::Fastest)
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

            $idEntry = $archive.CreateEntry("runtime-id.txt", [System.IO.Compression.CompressionLevel]::NoCompression)
            $idStream = $idEntry.Open()
            try {
                $writer = [System.IO.StreamWriter]::new($idStream, [System.Text.Encoding]::UTF8)
                try {
                    $writer.Write($bundleId)
                }
                finally {
                    $writer.Dispose()
                }
            }
            finally {
                $idStream.Dispose()
            }
        }
        finally {
            $archive.Dispose()
        }
    }
    finally {
        $archiveStream.Dispose()
    }

    if (-not (Test-Path -LiteralPath $outputRoot)) {
        New-Item -ItemType Directory -Path $outputRoot | Out-Null
    }

    $publishStaging = Join-Path $buildRoot "publish"
    New-Item -ItemType Directory -Path $publishStaging -Force | Out-Null

    Write-Host "Publishing the self-contained Windows x64 executable (v$cleanVersion)..."
    & dotnet publish $project `
        --configuration Release `
        --runtime win-x64 `
        --self-contained true `
        --output $publishStaging `
        "-p:AssemblyName=Studio10" `
        "-p:Version=$cleanVersion" `
        "-p:FileVersion=$cleanVersion.0" `
        "-p:AssemblyVersion=$cleanVersion.0" `
        "-p:RuntimeBundlePath=$bundlePath" `
        "-p:PublishSingleFile=true" `
        "-p:IncludeNativeLibrariesForSelfExtract=true" `
        "-p:IncludeAllContentForSelfExtract=true" `
        "-p:EnableCompressionInSingleFile=true" `
        "-p:DebugSymbols=false" `
        "-p:DebugType=None" `
        "-p:PublishTrimmed=false"
    if ($LASTEXITCODE -ne 0) {
        throw "The single-file publish failed with exit code $LASTEXITCODE."
    }

    $stagedExe = Join-Path $publishStaging "Studio10.exe"
    if (-not (Test-Path -LiteralPath $stagedExe -PathType Leaf)) {
        throw "Publish completed but the expected executable was not created: $stagedExe"
    }
    Move-Item -LiteralPath $stagedExe -Destination $outputExe -Force

    $exe = Get-Item -LiteralPath $outputExe
    $sha256 = (Get-FileHash -LiteralPath $outputExe -Algorithm SHA256).Hash.ToLowerInvariant()
    Set-Content -LiteralPath $checksumFile -Value "$sha256  Studio10.exe" -Encoding Ascii -NoNewline
    Write-Host ("Created {0} ({1:N1} MB)" -f $exe.FullName, ($exe.Length / 1MB))
    Write-Host ("SHA-256: {0} -> {1}" -f $sha256, $checksumFile)
}
finally {
    if (Test-Path -LiteralPath $buildRoot) {
        Remove-Item -LiteralPath $buildRoot -Recurse -Force
    }
}
