[CmdletBinding()]
param([switch] $PreflightOnly, [switch] $ReplaceMarketplaceSource, [switch] $ViewerOnly, [string] $MachineDataRoot)

$ErrorActionPreference = 'Stop'

if ($ViewerOnly -and ($PreflightOnly -or $ReplaceMarketplaceSource)) {
    throw 'ViewerOnly cannot be combined with PreflightOnly or ReplaceMarketplaceSource.'
}

if (-not [string]::IsNullOrWhiteSpace($MachineDataRoot) -and -not [IO.Path]::IsPathFullyQualified($MachineDataRoot)) {
    throw 'MachineDataRoot must be an absolute CAVE data directory.'
}

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$pluginPath = Join-Path $repoRoot 'plugins\cave'
$marketplacePath = Join-Path $repoRoot '.agents\plugins\marketplace.json'
$validationScript = Join-Path $PSScriptRoot 'validate-plugin.ps1'
$toolingModule = Join-Path $PSScriptRoot 'plugin-tooling.psm1'

foreach ($requiredPath in @($pluginPath, $marketplacePath, $validationScript, $toolingModule)) {
    if (-not (Test-Path -LiteralPath $requiredPath)) {
        throw "Required plugin-development path is missing: $requiredPath"
    }
}

Import-Module $toolingModule -Force
Test-CavePluginPackage -PluginPath $pluginPath -RepositoryRoot $repoRoot | Out-Null
$marketplaceName = Get-CaveRepositoryMarketplace -RepositoryRoot $repoRoot -PluginPath $pluginPath
$codexHomePath = if ($null -ne $env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
if ([string]::IsNullOrWhiteSpace($codexHomePath) -or -not [IO.Path]::IsPathFullyQualified($codexHomePath)) {
    throw 'CODEX_HOME must be an absolute directory when configured.'
}
if (-not $ViewerOnly) {
    $codexExecutable = Resolve-CaveCodexExecutable
    $marketplacePlan = Get-CaveMarketplaceRegistrationPlan -Executable $codexExecutable -RepositoryRoot $repoRoot `
        -PluginPath $pluginPath -ReplaceMarketplaceSource:$ReplaceMarketplaceSource
    if ($PreflightOnly) {
        Write-Host "CAVE installer preflight passed: cave@$marketplaceName; Codex backend: $codexExecutable"
        Write-Host "Marketplace action: $($marketplacePlan.Action); previous: '$($marketplacePlan.PreviousRoot)'; target: '$($marketplacePlan.TargetRoot)'."
        return
    }
}

$pluginServerPath = Join-Path $pluginPath 'server'
$viewerPort = 5098
$viewerBaseUri = "http://127.0.0.1:$viewerPort"
$pluginCacheRoot = Join-Path $codexHomePath "plugins\cache\$marketplaceName\cave"
# Desktop-packaged and standalone shells can resolve different local-data roots. An explicit
# existing installation target keeps viewer ownership and its workspace catalog together.

$machineCaveRoot = if ([string]::IsNullOrWhiteSpace($MachineDataRoot)) {
    Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)) 'CAVE'
} else { [IO.Path]::GetFullPath($MachineDataRoot) }
$machineViewerRoot = Join-Path $machineCaveRoot 'viewer'
$machineViewerExecutable = Join-Path $machineViewerRoot 'Cave.Host.exe'

function Invoke-CheckedNative {
    param(
        [Parameter(Mandatory)]
        [scriptblock] $Command,

        [Parameter(Mandatory)]
        [string] $Description
    )

    & $Command
    if ($LASTEXITCODE -ne 0) {
        throw "$Description failed with exit code $LASTEXITCODE."
    }
}

function Test-PathBelow {
    param(
        [Parameter(Mandatory)]
        [string] $Candidate,

        [Parameter(Mandatory)]
        [string] $Root
    )

    $canonicalCandidate = [IO.Path]::GetFullPath($Candidate)
    $canonicalRoot = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($Root)) + [IO.Path]::DirectorySeparatorChar
    return $canonicalCandidate.StartsWith($canonicalRoot, [StringComparison]::OrdinalIgnoreCase)
}

function Backup-CaveHookRunners {
    if (-not (Test-Path -LiteralPath $pluginCacheRoot -PathType Container)) {
        return @()
    }

    $backupRoot = Join-Path ([IO.Path]::GetTempPath()) "cave-hook-runners-$([guid]::NewGuid().ToString('N'))"
    New-Item -ItemType Directory -Path $backupRoot | Out-Null
    $backups = @()
    $index = 0
    foreach ($versionDirectory in Get-ChildItem -LiteralPath $pluginCacheRoot -Directory -ErrorAction SilentlyContinue) {
        $runnerPath = Join-Path $versionDirectory.FullName 'scripts\cave_activity_hook.py'
        if (-not (Test-Path -LiteralPath $runnerPath -PathType Leaf)) {
            continue
        }

        $backupPath = Join-Path $backupRoot "$index.py"
        Copy-Item -LiteralPath $runnerPath -Destination $backupPath
        $backups += [pscustomobject]@{
            BackupRoot = $backupRoot
            BackupPath = $backupPath
            RunnerPath = $runnerPath
        }
        $index++
    }

    if ($backups.Count -eq 0) {
        Remove-Item -LiteralPath $backupRoot
    }
    return $backups
}

function Restore-CaveHookRunners {
    param(
        [Parameter(Mandatory)]
        [AllowEmptyCollection()]
        [object[]] $Backups
    )

    foreach ($backup in $Backups) {
        if (-not (Test-Path -LiteralPath $backup.RunnerPath -PathType Leaf)) {
            New-Item -ItemType Directory -Path (Split-Path -Parent $backup.RunnerPath) -Force | Out-Null
            Copy-Item -LiteralPath $backup.BackupPath -Destination $backup.RunnerPath
        }
    }
}

function Update-CaveHookRunners {
    param(
        [Parameter(Mandatory)]
        [AllowEmptyCollection()]
        [object[]] $Backups,

        [Parameter(Mandatory)]
        [string] $SourcePath
    )

    foreach ($backup in $Backups) {
        # CONSTRAINT: active Codex tasks retain the PLUGIN_ROOT resolved when they
        # started. Refresh the backward-compatible runner at that stable path so a
        # local plugin reinstall repairs hooks without requiring a new task.
        Copy-Item -LiteralPath $SourcePath -Destination $backup.RunnerPath -Force
    }
}

function Remove-CaveHookRunnerBackups {
    param(
        [Parameter(Mandatory)]
        [AllowEmptyCollection()]
        [object[]] $Backups
    )

    foreach ($backupPath in @($Backups.BackupPath | Sort-Object -Unique)) {
        if (Test-Path -LiteralPath $backupPath -PathType Leaf) {
            Remove-Item -LiteralPath $backupPath
        }
    }
    foreach ($backupRoot in @($Backups.BackupRoot | Sort-Object -Unique)) {
        if (Test-Path -LiteralPath $backupRoot -PathType Container) {
            if (-not (Test-PathBelow -Candidate $backupRoot -Root ([IO.Path]::GetTempPath()))) {
                throw "Refusing to remove hook-runner backup outside the temporary directory: $backupRoot"
            }
            Remove-Item -LiteralPath $backupRoot
        }
    }
}

function Stop-StableCaveViewerProcesses {
    foreach ($candidate in @(Get-Process -Name 'Cave.Host' -ErrorAction SilentlyContinue)) {
        $candidatePath = try { $candidate.Path } catch { $null }
        if ([string]::IsNullOrWhiteSpace($candidatePath) -or
            -not (Test-PathBelow -Candidate $candidatePath -Root $machineViewerRoot)) {
            continue
        }

        Stop-Process -Id $candidate.Id -ErrorAction Stop
        $candidate.WaitForExit(5000) | Out-Null
        Write-Host "Stopped stable CAVE viewer process $($candidate.Id)."
    }
}

function Stop-CaveViewerSupervisors {
    # A full plugin replacement can require unloading its old MCP binaries. Viewer-only
    # publication swaps a complete stable directory and keeps those connections alive.
    foreach ($candidate in @(Get-Process -Name 'Cave.Mcp' -ErrorAction SilentlyContinue)) {
        $candidatePath = try { $candidate.Path } catch { $null }
        if ([string]::IsNullOrWhiteSpace($candidatePath) -or
            -not (Test-PathBelow -Candidate $candidatePath -Root $pluginCacheRoot)) {
            continue
        }
        Stop-Process -Id $candidate.Id -ErrorAction Stop
        if (-not $candidate.WaitForExit(5000)) {
            throw "CAVE supervisor $($candidate.Id) did not exit; refusing to replace its viewer payload."
        }
        Write-Host "Stopped CAVE viewer supervisor $($candidate.Id)."
    }
}

function Stop-CurrentCaveViewer {
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $viewerPort -ErrorAction SilentlyContinue |
        Sort-Object OwningProcess -Unique)
    if ($listeners.Count -eq 0) {
        Stop-StableCaveViewerProcesses
        return
    }

    if ($listeners.Count -ne 1) {
        throw "More than one process is listening on CAVE port $viewerPort; refusing an ambiguous restart."
    }

    $listener = $listeners[0]
    $viewerProcess = Get-Process -Id $listener.OwningProcess -ErrorAction SilentlyContinue
    if (-not $viewerProcess) {
        Stop-StableCaveViewerProcesses
        return
    }
    $viewerPath = $viewerProcess.Path
    $isKnownViewer = $viewerProcess.ProcessName -eq 'Cave.Host' -and
        -not [string]::IsNullOrWhiteSpace($viewerPath) -and
        ((Test-PathBelow -Candidate $viewerPath -Root $repoRoot) -or
         (Test-PathBelow -Candidate $viewerPath -Root $pluginCacheRoot) -or
         (Test-PathBelow -Candidate $viewerPath -Root $machineViewerRoot))
    if (-not $isKnownViewer) {
        throw "Port $viewerPort is owned by '$($viewerProcess.ProcessName)' at '$viewerPath'; refusing to stop an unrelated process."
    }

    Stop-Process -Id $viewerProcess.Id
    $viewerProcess.WaitForExit(5000) | Out-Null
    Write-Host "Stopped stale CAVE viewer process $($viewerProcess.Id)."
    Stop-StableCaveViewerProcesses
}

function Move-StableCaveViewerAside {
    param([Parameter(Mandatory)] [string] $Destination)
    foreach ($attempt in 1..5) {
        Stop-CurrentCaveViewer
        if (-not (Test-Path -LiteralPath $machineViewerRoot -PathType Container)) {
            return
        }
        try {
            [IO.Directory]::Move($machineViewerRoot, $Destination)
            return
        }
        catch {
            if ($attempt -eq 5) { throw }
            # A still-connected MCP supervisor may have started the complete old payload
            # between stopping the viewer and moving its directory. Stop only that viewer and retry.
            Start-Sleep -Milliseconds 200
        }
    }
}

function Get-HealthyStableCaveViewer {
    param([Parameter(Mandatory)] [string] $ExpectedVersion, [Parameter(Mandatory)] [string] $ExpectedIndexHash)
    try {
        $runtime = Invoke-RestMethod -Uri "$viewerBaseUri/api/runtime?viewerProtocolVersion=3" -TimeoutSec 2 -NoProxy
        $health = Invoke-RestMethod -Uri "$viewerBaseUri/health" -TimeoutSec 2 -NoProxy
        if ($runtime.viewerProtocolVersion -ne 3 -or ([string] $health).Trim() -ne 'Healthy') {
            return $null
        }
        $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $viewerPort -ErrorAction SilentlyContinue |
            Sort-Object OwningProcess -Unique)
        if ($listeners.Count -ne 1) { return $null }
        $listener = Get-Process -Id $listeners[0].OwningProcess -ErrorAction Stop
        if ($listener.ProcessName -eq 'Cave.Host' -and
            [string]::Equals($listener.Path, $machineViewerExecutable, [StringComparison]::OrdinalIgnoreCase) -and
            $listener.MainModule.FileVersionInfo.ProductVersion -eq $ExpectedVersion) {
            # The fallback URL must serve this payload, including when an older supervisor starts it.
            $index = Invoke-WebRequest -Uri "$viewerBaseUri/activity" -TimeoutSec 3 -NoProxy
            $index.RawContentStream.Position = 0
            if ((Get-FileHash -InputStream $index.RawContentStream -Algorithm SHA256).Hash -ceq $ExpectedIndexHash) {
                return $listener
            }
        }
    }
    catch { return $null }
    return $null
}

function Start-InstalledCaveViewer {
    param([Parameter(Mandatory)] [string] $ExpectedVersion)
    $indexHash = (Get-FileHash -LiteralPath (Join-Path $machineViewerRoot 'wwwroot/index.html') -Algorithm SHA256).Hash
    $ready = Get-HealthyStableCaveViewer -ExpectedVersion $ExpectedVersion -ExpectedIndexHash $indexHash
    if ($ready) {
        Write-Host "CAVE viewer $ExpectedVersion is healthy in process $($ready.Id) at $viewerBaseUri."
        return
    }

    $viewerProcess = Start-Process `
        -FilePath $machineViewerExecutable `
        -WorkingDirectory $machineViewerRoot `
        -ArgumentList @("--Cave:WorkspaceCatalogRoot=`"$(Join-Path $machineCaveRoot 'workspaces')`"") `
        -WindowStyle Hidden `
        -PassThru
    $elapsed = [Diagnostics.Stopwatch]::StartNew()
    while ($elapsed.Elapsed -lt [TimeSpan]::FromSeconds(10)) {
        # Either the installer or a retained MCP supervisor can launch the complete new payload.
        $ready = Get-HealthyStableCaveViewer -ExpectedVersion $ExpectedVersion -ExpectedIndexHash $indexHash
        if ($ready) {
            Write-Host "CAVE viewer $ExpectedVersion is healthy in process $($ready.Id) at $viewerBaseUri."
            return
        }
        Start-Sleep -Milliseconds 250
    }

    if (-not $viewerProcess.HasExited) {
        Stop-Process -Id $viewerProcess.Id
    }
    throw "The installed CAVE viewer $ExpectedVersion did not serve its expected runtime and browser payload at $viewerBaseUri."
}

function Deploy-StableCaveViewer {
    param([Parameter(Mandatory)] [string] $SourceRoot)
    $payloadFiles = @('Cave.Host.exe', 'Cave.Host.dll', 'wwwroot\index.html')
    foreach ($relativePath in $payloadFiles) {
        if (-not (Test-Path -LiteralPath (Join-Path $SourceRoot $relativePath) -PathType Leaf)) {
            throw "The staged CAVE viewer is missing $relativePath."
        }
    }
    $transaction = [Guid]::NewGuid().ToString('N')
    $stage = Join-Path $machineCaveRoot "viewer-stage-$transaction"
    $backup = Join-Path $machineCaveRoot "viewer-backup-$transaction"
    foreach ($path in @($machineViewerRoot, $stage, $backup)) {
        if (-not (Test-PathBelow -Candidate $path -Root $machineCaveRoot)) {
            throw "Refusing a viewer operation outside the CAVE application-data root: $path"
        }
    }
    New-Item -ItemType Directory -Path $machineCaveRoot -Force | Out-Null
    $installLock = [IO.File]::Open((Join-Path $machineCaveRoot 'viewer-install.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    $healthy = $false
    $published = $false
    try {
        New-Item -ItemType Directory -Path $stage | Out-Null
        Get-ChildItem -LiteralPath $SourceRoot -Force | Copy-Item -Destination $stage -Recurse -Force -ErrorAction Stop
        foreach ($relativePath in $payloadFiles) {
            $sourceHash = (Get-FileHash -LiteralPath (Join-Path $SourceRoot $relativePath) -Algorithm SHA256).Hash
            $stageHash = (Get-FileHash -LiteralPath (Join-Path $stage $relativePath) -Algorithm SHA256).Hash
            if ($sourceHash -ne $stageHash) { throw "CAVE viewer staging verification failed for $relativePath." }
        }
        $expected = (Get-Item -LiteralPath (Join-Path $stage 'Cave.Host.exe')).VersionInfo.ProductVersion
        if ([string]::IsNullOrWhiteSpace($expected)) { throw 'The staged CAVE viewer has no build version.' }
        $previousVersion = if (Test-Path -LiteralPath $machineViewerExecutable -PathType Leaf) {
            (Get-Item -LiteralPath $machineViewerExecutable).VersionInfo.ProductVersion
        }
        if (-not $ViewerOnly) { Stop-CaveViewerSupervisors }
        Move-StableCaveViewerAside -Destination $backup
        # Sibling renames publish complete payloads only. An old supervisor can see the old
        # executable, a briefly absent executable, or the new executable, with no partial copy.
        [IO.Directory]::Move($stage, $machineViewerRoot)
        $published = $true
        Start-InstalledCaveViewer -ExpectedVersion $expected
        $healthy = $true
    }
    catch {
        $failure = $_
        if ($published -or (Test-Path -LiteralPath $backup -PathType Container)) {
            try {
                if ($published) { Move-StableCaveViewerAside -Destination $stage }
                if (Test-Path -LiteralPath $backup -PathType Container) {
                    [IO.Directory]::Move($backup, $machineViewerRoot)
                    if ($previousVersion) { Start-InstalledCaveViewer -ExpectedVersion $previousVersion }
                }
            }
            catch { throw "CAVE viewer update failed ($($failure.Exception.Message)). Recovery also failed ($($_.Exception.Message))." }
        }
        throw $failure
    }
    finally {
        try {
            if (Test-Path -LiteralPath $stage -PathType Container) { Remove-Item -LiteralPath $stage -Recurse -Force }
            if ($healthy -and (Test-Path -LiteralPath $backup -PathType Container)) { Remove-Item -LiteralPath $backup -Recurse -Force }
        }
        finally { $installLock.Dispose() }
    }
}

if ($ViewerOnly -and -not (Test-Path -LiteralPath $machineViewerExecutable -PathType Leaf)) {
    throw 'ViewerOnly requires an existing stable CAVE viewer. Run the full installer for initial setup.'
}

# Desktop fingerprints the installed plugin payload for hook trust. ViewerOnly stages outside
# the package and does not reinstall it or refresh the hook runners for existing tasks.
$stagingRoot = [IO.Path]::GetTempPath()
$viewerStaging = if ($ViewerOnly) { Join-Path $stagingRoot "cave-viewer-$([guid]::NewGuid().ToString('N'))" } else { $pluginServerPath }

Push-Location $repoRoot
try {
    Invoke-CheckedNative {
        npm --prefix src/Cave.Ui run build
    } 'CAVE UI build'

    if (-not $ViewerOnly) {
        Invoke-CheckedNative {
            dotnet publish src/Cave.Mcp/Cave.Mcp.csproj --configuration Release --runtime win-x64 --self-contained false --output $pluginServerPath
        } 'CAVE MCP server publish'
    }

    Invoke-CheckedNative {
        dotnet publish src/Cave.Host/Cave.Host.csproj --configuration Release --runtime win-x64 --self-contained false --output $viewerStaging
    } 'CAVE machine viewer publish'

    if ($ViewerOnly) {
        Deploy-StableCaveViewer -SourceRoot $viewerStaging
        $productVersion = (Get-Item -LiteralPath $machineViewerExecutable).VersionInfo.ProductVersion
        Write-Host "Installed CAVE viewer $productVersion with the existing Codex plugin package."
        return
    }

    foreach ($requiredExecutable in @('Cave.Mcp.exe', 'Cave.Host.exe')) {
        if (-not (Test-Path -LiteralPath (Join-Path $pluginServerPath $requiredExecutable))) {
            throw "The published plugin is missing $requiredExecutable."
        }
    }
}
finally {
    Pop-Location
    if ($ViewerOnly -and (Test-Path -LiteralPath $viewerStaging -PathType Container)) {
        $resolvedStage = (Resolve-Path -LiteralPath $viewerStaging).ProviderPath
        if ((Test-PathBelow -Candidate $resolvedStage -Root $stagingRoot) -and
            [IO.Path]::GetFileName($resolvedStage) -match '^cave-viewer-[0-9a-f]{32}$') {
            Remove-Item -LiteralPath $resolvedStage -Recurse -Force
        }
    }
}

$hookRunnerBackups = @(Backup-CaveHookRunners)
$pluginInstalled = $false
$marketplaceRegistered = $false
try {
    $currentPluginVersion = Set-CavePluginCachebuster -PluginPath $pluginPath
    Invoke-CheckedNative {
        pwsh -NoProfile -File $validationScript -PluginPath $pluginPath -RequireBinaries
    } 'Plugin validation'
    Set-CaveMarketplaceRegistration -Executable $codexExecutable -Plan $marketplacePlan
    $marketplaceRegistered = $true
    Invoke-CaveCodexJson -Executable $codexExecutable -Arguments @('plugin', 'add', "cave@$marketplaceName", '--json') | Out-Null
    $pluginInstalled = $true
}
catch {
    if ($marketplaceRegistered -and $marketplacePlan.Action -eq 'Replace') {
        $originalFailure = $_.Exception
        $recovery = Restore-CaveMarketplaceSource -Executable $codexExecutable -Plan $marketplacePlan
        throw [InvalidOperationException]::new("CAVE plugin installation failed: $($originalFailure.Message) $recovery", $originalFailure)
    }
    throw
}
finally {
    # CONSTRAINT: Codex resolves PLUGIN_ROOT when a task starts. Reinstalling the plugin removes the
    # versioned cache path, so preserve its tiny hook runner until every older task has naturally ended.
    Restore-CaveHookRunners -Backups $hookRunnerBackups
    Remove-CaveHookRunnerBackups -Backups $hookRunnerBackups
}

if ($pluginInstalled) {
    Update-CaveHookRunners `
        -Backups $hookRunnerBackups `
        -SourcePath (Join-Path $pluginPath 'scripts\cave_activity_hook.py')
}

foreach ($hookRunnerBackup in $hookRunnerBackups) {
    if (-not (Test-Path -LiteralPath $hookRunnerBackup.RunnerPath -PathType Leaf)) {
        throw "The plugin update severed an active-task hook runner: $($hookRunnerBackup.RunnerPath)"
    }
}
if ($hookRunnerBackups.Count -gt 0) {
    Write-Host "Preserved and refreshed $($hookRunnerBackups.Count) version-addressed CAVE hook runner(s) for active Codex tasks."
}

$installedPlugin = (Invoke-CaveCodexJson -Executable $codexExecutable -Arguments @('plugin', 'list', '--json') -RequiredArrayProperty 'installed').installed | Where-Object {
    $_.pluginId -eq "cave@$marketplaceName" -and $_.installed -and $_.enabled
} | Select-Object -First 1
if ($null -eq $installedPlugin -or $installedPlugin.version -cne $currentPluginVersion) {
    throw 'Codex did not report the newly installed CAVE plugin version.'
}

$installedServerRoot = Join-Path $pluginCacheRoot "$($installedPlugin.version)\server"
$installedViewer = Join-Path $installedServerRoot 'Cave.Host.exe'
if (-not (Test-Path -LiteralPath $installedViewer -PathType Leaf)) {
    throw "The installed CAVE viewer is missing: $installedViewer"
}

foreach ($binaryName in @('Cave.Mcp.exe', 'Cave.Host.exe')) {
    $publishedHash = (Get-FileHash -LiteralPath (Join-Path $pluginServerPath $binaryName) -Algorithm SHA256).Hash
    $cachedHash = (Get-FileHash -LiteralPath (Join-Path $installedServerRoot $binaryName) -Algorithm SHA256).Hash
    if ($publishedHash -cne $cachedHash) { throw "Installed plugin $binaryName does not match the published payload." }
}

Deploy-StableCaveViewer -SourceRoot $installedServerRoot

Write-Host "Installed cave@$marketplaceName from $pluginPath"
$capture = $null
try {
    $capture = Invoke-RestMethod -Uri "$viewerBaseUri/api/activity/capture" -TimeoutSec 12
}
catch {
    # Viewer health was already verified. Keep an unavailable diagnostic distinct from installation failure.
}
if ($capture.desktopStatus -eq 'Trusted') {
    Write-Host 'Codex Desktop trusts the CAVE activity hooks.'
}
elseif ($capture.desktopStatus) {
    Write-Warning "Codex Desktop CAVE hooks ($($capture.desktopStatus)). Check Settings > Hooks in Desktop."
}
else {
    Write-Warning 'Codex Desktop hook status could not be checked. Check Settings > Hooks in Desktop.'
}

if ($capture.cliStatus -eq 'Trusted') {
    Write-Host 'The standalone Codex CLI trusts the CAVE activity hooks.'
}
else {
    $cliStatus = $capture.cliStatus ?? 'Unavailable'
    Write-Warning "Standalone Codex CLI CAVE hooks ($cliStatus). Check /hooks in the CLI."
}
