[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [string]$Version = $env:PENDIX_VERSION,
    [switch]$NoModifyPath,
    [string]$ReleaseBaseUrl = $env:PENDIX_RELEASE_BASE_URL,
    [string]$InstallDir = $(if ($env:PENDIX_INSTALL_DIR) { $env:PENDIX_INSTALL_DIR } else { Join-Path $HOME ".pendix\bin" })
)

$ErrorActionPreference = "Stop"
$App = "pendix"
$ReleasesUrl = if ($env:PENDIX_RELEASES_URL) { $env:PENDIX_RELEASES_URL } else { "https://api.pendix.dev/releases/latest" }
$GithubReleasesUrl = if ($env:PENDIX_GITHUB_RELEASES_URL) { $env:PENDIX_GITHUB_RELEASES_URL } else { "https://api.github.com/repos/Joseph-Brendan/pendix/releases" }

function Fail([string]$Message) {
    Write-Error "Error: $Message" -ErrorAction Stop
}

$architecture = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture
switch ($architecture) {
    "X64" { $target = "windows-x64" }
    default { Fail "unsupported CPU architecture: $architecture. Pendix currently ships a Windows x64 binary." }
}

if (-not $Version) {
    try {
        $latest = Invoke-RestMethod -Uri $ReleasesUrl -UseBasicParsing
        $Version = $latest.version
    } catch {
        $Version = $null
    }

    if (-not $Version) {
        try {
            $headers = @{
                Accept = "application/vnd.github+json"
                "User-Agent" = "pendix-installer"
            }
            $releases = @(Invoke-RestMethod -Uri $GithubReleasesUrl -Headers $headers -UseBasicParsing) |
                Where-Object { -not $_.draft -and $_.tag_name }
            $stable = $releases | Where-Object { -not $_.prerelease } | Select-Object -First 1
            if ($stable) {
                $Version = [string]$stable.tag_name
            } else {
                $prerelease = $releases | Where-Object { $_.prerelease } | Select-Object -First 1
                if ($prerelease) {
                    $Version = ([string]$prerelease.tag_name).TrimStart("v")
                    Write-Host "No stable release yet. Installing test release $Version."
                }
            }
        } catch {
            $Version = $null
        }
    }

    if (-not $Version) {
        Fail "could not read the latest Pendix version from $ReleasesUrl or $GithubReleasesUrl. Pass -Version <version>."
    }
}
$Version = $Version.TrimStart("v")
if (-not $Version) { Fail "a version is required" }

if (-not $ReleaseBaseUrl) {
    $ReleaseBaseUrl = "https://github.com/Joseph-Brendan/pendix/releases/download/v$Version"
}
$ReleaseBaseUrl = $ReleaseBaseUrl.TrimEnd("/")
$archive = "$App-$target.zip"
$temp = Join-Path ([System.IO.Path]::GetTempPath()) ("pendix-install-" + [guid]::NewGuid().ToString("N"))

function Get-ReleaseFile([string]$Name, [string]$Destination) {
    $uri = "$ReleaseBaseUrl/$Name"
    if ($uri -match "^file://") {
        $local = ([uri]$uri).LocalPath
        Copy-Item -LiteralPath $local -Destination $Destination
        return
    }
    if ($uri -match "^https?://") {
        Invoke-WebRequest -Uri $uri -OutFile $Destination -UseBasicParsing
        return
    }
    if (Test-Path -LiteralPath $uri) {
        Copy-Item -LiteralPath $uri -Destination $Destination
        return
    }
    Invoke-WebRequest -Uri $uri -OutFile $Destination -UseBasicParsing
}

try {
    New-Item -ItemType Directory -Force -Path $temp | Out-Null
    Write-Host "Installing Pendix $Version for $target"
    Get-ReleaseFile $archive (Join-Path $temp $archive)
    Get-ReleaseFile "SHA256SUMS" (Join-Path $temp "SHA256SUMS")

    $line = Get-Content -LiteralPath (Join-Path $temp "SHA256SUMS") |
        Where-Object {
            $parts = $_ -split "\s+"
            $parts.Length -ge 2 -and $parts[1].TrimStart("*") -eq $archive
        } |
        Select-Object -First 1
    if (-not $line) { Fail "SHA256SUMS does not contain $archive" }
    $expected = ($line -split "\s+")[0].ToLowerInvariant()
    $actual = (Get-FileHash -LiteralPath (Join-Path $temp $archive) -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($expected -ne $actual) {
        Fail "Checksum mismatch for $archive. Expected $expected but got $actual. Nothing was installed."
    }

    Expand-Archive -LiteralPath (Join-Path $temp $archive) -DestinationPath (Join-Path $temp "unpacked") -Force
    $binary = Get-ChildItem -LiteralPath (Join-Path $temp "unpacked") -Recurse -File -Filter "$App.exe" |
        Select-Object -First 1
    if (-not $binary) { Fail "the release archive did not contain a Pendix binary" }

    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    Copy-Item -LiteralPath $binary.FullName -Destination (Join-Path $InstallDir "$App.exe") -Force

    if (-not $NoModifyPath) {
        $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
        $parts = @($userPath -split ";" | Where-Object { $_ })
        if ($parts -notcontains $InstallDir) {
            [Environment]::SetEnvironmentVariable("Path", (($parts + $InstallDir) -join ";"), "User")
        }
        if (($env:Path -split ";") -notcontains $InstallDir) {
            $env:Path = "$InstallDir;$env:Path"
        }
    }

    if ($env:GITHUB_ACTIONS -eq "true" -and $env:GITHUB_PATH) {
        Add-Content -LiteralPath $env:GITHUB_PATH -Value $InstallDir
    }

    Write-Host ""
    Write-Host "Pendix $Version is installed."
    Write-Host "Type pendix to start"
} finally {
    if (Test-Path -LiteralPath $temp) {
        Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
    }
}
