@echo off
:: ============================================================
::  MyHub Auto-Complete - Edge extension setup
::  Install / update / uninstall. Double-click to run. No admin rights needed.
::  Downloads the latest release from GitHub into %LOCALAPPDATA%\myhub-ext,
::  the folder Edge loads the extension from (edge://extensions > Load unpacked).
::  After an update, click "Reload extension" in the MyHub popup.
:: ============================================================

set "PS_TEMP=%TEMP%\myhub-setup-%RANDOM%.ps1"

:: Use PowerShell to extract everything after ::__PS_BEGIN__ from this file
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command ^
  "$lines = [IO.File]::ReadAllLines('%~f0');" ^
  "$start = -1;" ^
  "for ($i=0; $i -lt $lines.Count; $i++) { if ($lines[$i] -eq '::__PS_BEGIN__') { $start = $i + 1; break } };" ^
  "if ($start -ge 0) { [IO.File]::WriteAllLines('%PS_TEMP%', $lines[$start..($lines.Count-1)]) }"

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PS_TEMP%"
set "RC=%ERRORLEVEL%"

del /f /q "%PS_TEMP%" >nul 2>&1
exit /b %RC%

::__PS_BEGIN__
# =============================================================
# MyHub Auto-Complete - Edge extension setup (PowerShell)
# =============================================================

$ErrorActionPreference = 'Stop'

# Status lines as in therepos/windows: Green, Yellow, Red and Gray give the tag
function Say([string]$Msg, [string]$Color = 'Gray') {
    $tag = @{ Green = ' OK '; Yellow = 'WARN'; Red = 'FAIL'; Gray = 'INFO' }[$Color]
    Write-Host "  [$tag]" -ForegroundColor $Color -NoNewline
    Write-Host " $Msg"
}
# The live line "[ /  ] Label  0:15", turning in place while $Work runs: the same as in therepos/windows and
# therepos/proxmox. Returns what $Work returns; the time is in $script:LiveTime. $Work must not print or ask.
$script:LiveTime = ''
function Invoke-Live([string]$Label, [scriptblock]$Work) {
    # PowerShell's own bar would draw over the line; Expand-Archive reads only the global setting
    $global:ProgressPreference = 'SilentlyContinue'
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $live = $Host.Name -notlike '*ISE*'
    try { if ([Console]::IsOutputRedirected) { $live = $false } } catch { $live = $false }
    if ($live) {
        # A second runspace draws it, so the download itself runs as usual
        $stop = New-Object Threading.ManualResetEvent $false
        $drawer = [PowerShell]::Create()
        [void]$drawer.AddScript({
            param($Label, $Stop, $Clock)
            $width = 79; try { $width = [Math]::Max(40, [Console]::WindowWidth - 1) } catch {}
            $color = [Console]::ForegroundColor
            $n = 0
            do {
                $time = '  {0}:{1:00}' -f [int][Math]::Floor($Clock.Elapsed.TotalMinutes), $Clock.Elapsed.Seconds
                $room = $width - 9 - $time.Length
                $text = if ($Label.Length -gt $room) { $Label.Substring(0, $room) } else { $Label }
                [Console]::ForegroundColor = 'Cyan'
                [Console]::Write("`r  [ " + ('|', '/', '-', '\')[$n % 4] + '  ] ')
                [Console]::ForegroundColor = $color
                [Console]::Write($text)
                [Console]::ForegroundColor = 'DarkGray'
                [Console]::Write($time)
                [Console]::ForegroundColor = $color
                $n++
            } while (-not $Stop.WaitOne(250))
            [Console]::Write("`r" + (' ' * $width) + "`r")
        }).AddArgument($Label).AddArgument($stop).AddArgument($clock)
        $run = $drawer.BeginInvoke()
    } else { Say $Label }
    try { & $Work } finally {
        if ($live) {
            [void]$stop.Set()
            try { [void]$drawer.EndInvoke($run) } catch {}
            $drawer.Dispose(); $stop.Dispose()
        }
        $script:LiveTime = '{0}:{1:00}' -f [int][Math]::Floor($clock.Elapsed.TotalMinutes), $clock.Elapsed.Seconds
    }
}

# ═════════════════════════════════════════════════════════════
# CONFIG
# ═════════════════════════════════════════════════════════════

$ExtName    = 'MyHub Auto-Complete'
$AssetFile  = 'ext-myhub.zip'
$GithubRepo = 'therepos/extensions'
$TagPrefix  = 'myhub-v'
$DestDir    = Join-Path $env:LOCALAPPDATA 'myhub-ext'

# ═════════════════════════════════════════════════════════════

$Host.UI.RawUI.WindowTitle = "$ExtName Setup"
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls13

# =============================================================
# FUNCTIONS
# =============================================================

function Get-InstalledVersion {
    $mf = Join-Path $DestDir 'manifest.json'
    if (-not (Test-Path $mf)) { return $null }
    try { return (Get-Content $mf -Raw | ConvertFrom-Json).version } catch { return '?' }
}

function Resolve-Release {
    # Latest release whose tag starts with our prefix, by version number, and the zip asset in it.
    $apiUrl = "https://api.github.com/repos/$GithubRepo/releases?per_page=50"
    try {
        $releases = Invoke-Live "Finding the latest $ExtName release" {
            Invoke-RestMethod -Uri $apiUrl -Headers @{ 'User-Agent' = 'myhub-setup' } -ErrorAction Stop
        }
    } catch {
        throw "Cannot reach GitHub API: $($_.Exception.Message)"
    }

    $matched = $releases |
        Where-Object { $_.tag_name -like "$TagPrefix*" } |
        Sort-Object {
            $v = $_.tag_name.Substring($TagPrefix.Length)
            try { [version]$v } catch { [version]'0.0' }
        } -Descending |
        Select-Object -First 1

    if (-not $matched) {
        throw "No release found with tag prefix '$TagPrefix'"
    }

    $asset = $matched.assets | Where-Object { $_.name -eq $AssetFile } | Select-Object -First 1
    if (-not $asset) {
        throw "$AssetFile not found in release $($matched.tag_name)"
    }

    Say "Found $($matched.tag_name)  $script:LiveTime" 'Green'
    return @{ tag = $matched.tag_name; version = $matched.tag_name.Substring($TagPrefix.Length); url = $asset.browser_download_url }
}

function Install-Extension($rel) {
    # Download the zip, unpack it next to it, then replace the contents of $DestDir.
    # The folder itself is kept, Edge remembers it by path.
    $stamp  = [guid]::NewGuid().ToString('N')
    $tmpZip = Join-Path $env:TEMP "myhub-ext-$stamp.zip"
    $tmpDir = Join-Path $env:TEMP "myhub-ext-$stamp"

    try {
        Invoke-Live "Downloading $AssetFile" {
            Invoke-WebRequest -Uri $rel.url -OutFile $tmpZip -UseBasicParsing -ErrorAction Stop
            Expand-Archive -Path $tmpZip -DestinationPath $tmpDir -Force
        }
        if (-not (Test-Path (Join-Path $tmpDir 'manifest.json'))) { throw 'manifest.json missing in the download' }

        if (Test-Path $DestDir) {
            Get-ChildItem -Path $DestDir -Force | Remove-Item -Recurse -Force
        } else {
            New-Item -Path $DestDir -ItemType Directory -Force | Out-Null
        }
        Copy-Item -Path (Join-Path $tmpDir '*') -Destination $DestDir -Recurse -Force
        Say "Installed $($rel.tag) into $DestDir  $script:LiveTime" 'Green'
    } catch {
        Say "Install failed: $($_.Exception.Message)" 'Red'
        Say "Check your internet connection." 'Yellow'
        Read-Host "`n  Press Enter to exit"
        exit 1
    } finally {
        Remove-Item -Path $tmpZip, $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Show-LoadSteps {
    try { Set-Clipboard -Value $DestDir } catch {}
    Write-Host ''
    Write-Host '  Load it in Edge (one time):' -ForegroundColor Cyan
    Write-Host '    1. Open edge://extensions and turn on Developer mode (bottom left).'
    Write-Host '    2. Click "Load unpacked" and paste the folder path (already copied to the clipboard):'
    Write-Host "       $DestDir"
    Write-Host '    3. Pin the extension, open MyHub, click its icon, press Start.'
    Write-Host ''
    Write-Host '  Later updates: run this file again, choose U, then click "Reload extension" in the popup.'
    try { Start-Process 'msedge.exe' 'edge://extensions' } catch {}
}

# =============================================================
# MAIN
# =============================================================

Write-Host ''
Write-Host '  ========================================' -ForegroundColor Cyan
Write-Host "    $ExtName - Edge extension setup" -ForegroundColor Cyan
Write-Host '  ========================================' -ForegroundColor Cyan
Write-Host ''

$installed = Get-InstalledVersion

if ($installed) {
    Write-Host "  $ExtName v$installed is installed at:"
    Write-Host "    $DestDir"
    Write-Host ''
    Write-Host '  [U] Update    - download latest version'
    Write-Host '  [R] Uninstall - remove the extension files'
    Write-Host '  [C] Cancel'
    Write-Host ''

    $ans = Read-Host '  Choose (U/R/C)'

    switch ($ans.Trim().ToUpper()) {
        'U' {
            try { $rel = Resolve-Release } catch {
                Say "$($_.Exception.Message)" 'Red'
                Read-Host "`n  Press Enter to exit"
                exit 1
            }
            if ($rel.version -eq $installed) {
                $again = Read-Host "  v$installed is already the latest. Reinstall anyway? (Y/N)"
                if ($again.Trim().ToUpper() -ne 'Y') { Say 'Cancelled'; Read-Host "`n  Press Enter to exit"; exit 0 }
            }
            Install-Extension $rel
            Write-Host ''
            Say 'Updated. In Edge, open the MyHub popup and click "Reload extension"' 'Green'
            Say '(or edge://extensions > Reload). No need to restart Edge.' 'Green'
        }
        'R' {
            try {
                Remove-Item -Path $DestDir -Recurse -Force -ErrorAction Stop
                Say "Removed $DestDir." 'Green'
                Say "In Edge, open edge://extensions and click Remove on $ExtName." 'Green'
            } catch {
                Say "Could not remove $DestDir." 'Red'
            }
        }
        default {
            Say 'Cancelled'
        }
    }
} else {
    try { $rel = Resolve-Release } catch {
        Say "$($_.Exception.Message)" 'Red'
        Read-Host "`n  Press Enter to exit"
        exit 1
    }
    Install-Extension $rel
    Show-LoadSteps
}

Write-Host ''
Read-Host '  Press Enter to exit'
