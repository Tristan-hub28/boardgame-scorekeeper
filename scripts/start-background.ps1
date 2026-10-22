param([switch]$OpenBrowser)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$localUrl = 'http://localhost:5173/'
$logPath = Join-Path $projectRoot 'launcher.log'
$mutex = New-Object System.Threading.Mutex($false, 'Local\TongzhuoScorekeeper5173')
$ownsMutex = $false

function Get-ServiceState {
    $response = $null
    $reader = $null
    try {
        # Loopback health checks must not depend on the user's internet proxy.
        $request = [System.Net.HttpWebRequest]::Create('http://127.0.0.1:5173/')
        $request.Proxy = $null
        $request.Timeout = 1500
        $request.ReadWriteTimeout = 1500
        $response = $request.GetResponse()
        $reader = New-Object System.IO.StreamReader($response.GetResponseStream())
        $html = $reader.ReadToEnd()
        if ([int]$response.StatusCode -eq 200 -and $html -match 'content="Tongzhuo Scorekeeper"') {
            return 'ready'
        }
        return 'occupied'
    } catch {
        if ($_.Exception.Response) { return 'occupied' }
        return 'offline'
    } finally {
        if ($reader) { $reader.Dispose() }
        if ($response) { $response.Dispose() }
    }
}

try {
    try { $ownsMutex = $mutex.WaitOne(20000) }
    catch [System.Threading.AbandonedMutexException] { $ownsMutex = $true }
    if (-not $ownsMutex) { throw 'Another startup is taking too long. Try again shortly.' }

    $state = Get-ServiceState
    if ($state -eq 'occupied') { throw 'Port 5173 is occupied by another application. No process was stopped.' }
    if ($state -ne 'ready') {
        $nodePath = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
        if (-not (Test-Path -LiteralPath $nodePath)) {
            $nodePath = (Get-Command node -ErrorAction Stop).Source
        }
        foreach ($required in @('dist/index.html', 'node_modules/vite/bin/vite.js')) {
            if (-not (Test-Path -LiteralPath (Join-Path $projectRoot $required))) {
                throw "Missing $required. See README.md to install dependencies and build the app."
            }
        }
        # Serve the built app in one hidden process, independent of a terminal window.
        $server = Start-Process -FilePath $nodePath -ArgumentList @(
            'node_modules/vite/bin/vite.js', 'preview', '--host', '0.0.0.0',
            '--port', '5173', '--strictPort'
        ) -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru `
            -RedirectStandardOutput (Join-Path $projectRoot 'app-server.log') `
            -RedirectStandardError (Join-Path $projectRoot 'app-server-error.log')
        for ($attempt = 0; $attempt -lt 20; $attempt++) {
            Start-Sleep -Milliseconds 400
            $state = Get-ServiceState
            if ($state -eq 'ready') { break }
            if ($server.HasExited) { throw 'Server exited. See app-server-error.log for details.' }
        }
        if ($state -ne 'ready') { throw 'Server did not become ready. See app-server-error.log for details.' }
    }
    if ($OpenBrowser) {
        # This branch runs only from the user-clicked desktop shortcut.
        Start-Process -FilePath $localUrl
    }
    Write-Output "Scorekeeper ready: $localUrl"
} catch {
    $errorText = "$(Get-Date -Format o) $($_.Exception.Message)"
    Add-Content -LiteralPath $logPath -Value $errorText
    if ($OpenBrowser) {
        Add-Type -AssemblyName PresentationFramework
        [System.Windows.MessageBox]::Show("Scorekeeper could not start.`n$($_.Exception.Message)`nLog: $logPath", 'Scorekeeper') | Out-Null
    }
    Write-Error $errorText
    exit 1
} finally {
    if ($ownsMutex) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
