param([switch]$Remove)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$startupFolder = [Environment]::GetFolderPath('Startup')
$desktopFolder = [Environment]::GetFolderPath('Desktop')
# Use code points so this script also works in Windows PowerShell 5.1 without a UTF-8 BOM.
$desktopName = -join ([char[]]@(0x540c, 0x684c, 0x8ba1, 0x5206, 0x5668))
$startupLink = Join-Path $startupFolder 'Tongzhuo Scorekeeper.lnk'
$desktopLink = Join-Path $desktopFolder "$desktopName.lnk"

if ($Remove) {
    foreach ($link in @($startupLink, $desktopLink)) {
        if (Test-Path -LiteralPath $link) { Remove-Item -LiteralPath $link }
    }
    Write-Output 'Removed Scorekeeper startup and desktop shortcuts. Saved game data is unchanged.'
    exit 0
}

$shell = New-Object -ComObject WScript.Shell
$powershellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$launcherPath = Join-Path $PSScriptRoot 'start-background.ps1'
foreach ($entry in @(
    @{ Path = $startupLink; OpenBrowser = $false },
    @{ Path = $desktopLink; OpenBrowser = $true }
)) {
    $shortcut = $shell.CreateShortcut($entry.Path)
    $shortcut.TargetPath = $powershellExe
    $shortcut.Arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "{0}"{1}' -f $launcherPath, $(if ($entry.OpenBrowser) { ' -OpenBrowser' } else { '' })
    $shortcut.WorkingDirectory = $projectRoot
    $shortcut.WindowStyle = 7
    $shortcut.Description = 'Start and open Tongzhuo Board Game Scorekeeper'
    $shortcut.IconLocation = (Join-Path $env:SystemRoot 'System32\shell32.dll') + ',167'
    $shortcut.Save()
    Write-Output "Installed: $($entry.Path)"
}
