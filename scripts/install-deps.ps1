<#
.SYNOPSIS
    Installs or locates yt-dlp and ffmpeg on Windows using winget.
.DESCRIPTION
    Checks PATH and WinGet package directories for yt-dlp.exe, ffmpeg.exe, and ffprobe.exe.
    If missing, installs yt-dlp.yt-dlp (which bundles yt-dlp.FFmpeg and Deno) via winget.
#>
[CmdletBinding()]
param(
    [switch]$CheckOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Find-ToolBinary {
    param([Parameter(Mandatory)][string]$ExeName)

    $cmd = Get-Command $ExeName -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }

    $wingetRoot = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages'
    if (Test-Path $wingetRoot) {
        $match = Get-ChildItem -Path $wingetRoot -Recurse -Filter $ExeName -ErrorAction SilentlyContinue |
            Select-Object -First 1 -ExpandProperty FullName
        if ($match) { return $match }
    }
    return $null
}

$ytdlp = Find-ToolBinary -ExeName 'yt-dlp.exe'
$ffmpeg = Find-ToolBinary -ExeName 'ffmpeg.exe'
$ffprobe = Find-ToolBinary -ExeName 'ffprobe.exe'

if ((-not $ytdlp -or -not $ffmpeg) -and -not $CheckOnly) {
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        throw "winget is not available. Please install yt-dlp and ffmpeg manually and add them to PATH."
    }
    Write-Host "Installing yt-dlp and ffmpeg via winget..." -ForegroundColor Cyan
    winget install --id yt-dlp.yt-dlp --exact --silent --accept-package-agreements --accept-source-agreements
    $ytdlp = Find-ToolBinary -ExeName 'yt-dlp.exe'
    $ffmpeg = Find-ToolBinary -ExeName 'ffmpeg.exe'
    $ffprobe = Find-ToolBinary -ExeName 'ffprobe.exe'
}

[PSCustomObject]@{
    YtDlp   = $ytdlp
    Ffmpeg  = $ffmpeg
    Ffprobe = $ffprobe
    Ready   = [bool]($ytdlp -and $ffmpeg)
} | Format-List
