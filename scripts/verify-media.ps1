<#
.SYNOPSIS
    Verifies downloaded MP4 streams and audio levels using ffprobe and ffmpeg volumedetect.
.DESCRIPTION
    Inspects video/audio stream codecs and duration via ffprobe, then checks audio peak dB.
    If a matching .vtt transcript exists alongside the MP4, samples audio right at the first
    and last spoken timestamps (avoiding false alarms on long muted stretches in 4h+ split
    Microsoft Teams recordings).
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string]$Mp4Path,

    [int]$SampleSeconds = 12
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$resolvedMp4 = (Resolve-Path $Mp4Path).Path
$depsScript = Join-Path $PSScriptRoot 'install-deps.ps1'
$wingetRoot = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages'

function Get-Bin([string]$Name) {
    $c = Get-Command $Name -ErrorAction SilentlyContinue
    if ($c) { return $c.Source }
    if (Test-Path $wingetRoot) {
        return Get-ChildItem $wingetRoot -Recurse -Filter $Name -ErrorAction SilentlyContinue |
            Select-Object -First 1 -ExpandProperty FullName
    }
    throw "Missing $Name. Run $depsScript first."
}

$ffprobe = Get-Bin 'ffprobe.exe'
$ffmpeg = Get-Bin 'ffmpeg.exe'

Write-Host "=== Stream Metadata: $(Split-Path $resolvedMp4 -Leaf) ===" -ForegroundColor Cyan
& $ffprobe -v error -show_entries format=duration,size,bit_rate -show_entries stream=index,codec_type,codec_name,width,height -of json $resolvedMp4

$sampleTimestamps = @('00:00:05')
$vttPath = [System.IO.Path]::ChangeExtension($resolvedMp4, '.vtt')
if (Test-Path $vttPath) {
    $times = Select-String -Path $vttPath -Pattern '^(\d{2}:\d{2}:\d{2})\.\d+\s+-->' |
        ForEach-Object { $_.Matches[0].Groups[1].Value }
    if ($times) {
        $sampleTimestamps = @($times | Select-Object -First 1)
        $last = $times | Select-Object -Last 1
        if ($last -and ($sampleTimestamps -notcontains $last)) {
            $sampleTimestamps += $last
        }
    }
}

foreach ($ts in $sampleTimestamps) {
    Write-Host "`n=== Audio Volume Check @ $ts (${SampleSeconds}s window) ===" -ForegroundColor Cyan
    & $ffmpeg -ss $ts -t $SampleSeconds -i $resolvedMp4 -vn -af volumedetect -f null NUL 2>&1 |
        Select-String 'mean_volume|max_volume'
}
