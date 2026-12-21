# Run only on a fresh, disposable GitHub-hosted Windows runner.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:ORBIT_RUNNER_KIND -ne 'github-hosted' -or !$IsWindows) {
    throw 'The installer test requires a disposable Windows runner.'
}
if ($env:UPSTREAM -notmatch '^v\d+\.\d+\.\d+-nightly\.\d{8}\.\d+$' -or
    $env:VERSION -notmatch '^\d+\.\d+\.\d+-nightly\.\d{8}\.\d+$') {
    throw 'Unexpected Nightly version.'
}

function Get-NightlyRegistration {
    $roots = @(
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKCU:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
    )
    Get-ItemProperty -Path $roots -ErrorAction SilentlyContinue |
        Where-Object { $_.DisplayName -match '^(T3 Code|Orbit) \(Nightly\)' }
}

function Confirm-ArtifactHash([string]$File, [string]$Manifest) {
    $leaf = [regex]::Escape([IO.Path]::GetFileName($File))
    $pattern = '(?im)^([a-f0-9]{64})\s+\*?' + $leaf + '\s*$'
    $digest = [regex]::Match((Get-Content -Raw -LiteralPath $Manifest), $pattern)
    if (!$digest.Success -or (Get-FileHash -Algorithm SHA256 -LiteralPath $File).Hash -ne $digest.Groups[1].Value) {
        throw "SHA256 mismatch for $File"
    }
}

function Install-NightlyPackage([string]$File) {
    $process = Start-Process -FilePath $File -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "Installer failed with exit code $($process.ExitCode)" }
    $items = @(Get-NightlyRegistration)
    if ($items.Count -ne 1) { throw "Expected one Nightly registration, got $($items.Count)" }
    $entry = $items[0]
    if ($entry.UninstallString -notmatch '^"([^"]+)"') { throw 'Uninstaller path missing.' }
    $location = Split-Path -Path $Matches[1] -Parent
    $exe = Join-Path $location 'T3 Code (Nightly).exe'
    if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw "Missing existing launcher at $exe" }
    Write-Host "$($entry.DisplayName) -- $($entry.PSChildName) -- $location"
    [pscustomobject]@{ Key = $entry.PSPath; Name = $entry.DisplayName; Directory = $location }
}

if (@(Get-NightlyRegistration).Count) { throw 'Unexpected pre-existing installation.' }
$upstreamFile = "T3-Code-$($env:UPSTREAM.Substring(1))-x64.exe"
$base = "https://github.com/pingdotgg/t3code/releases/download/$env:UPSTREAM"
# Upstream SHA256SUMS covers CLI archives only. Use the release asset digest for the desktop EXE.
$metadata = gh api "repos/pingdotgg/t3code/releases/tags/$env:UPSTREAM"
if ($LASTEXITCODE -ne 0) { throw 'Could not resolve the upstream release.' }
Remove-Item Env:GH_TOKEN
$release = ($metadata -join [Environment]::NewLine) | ConvertFrom-Json -Depth 100
$assets = @($release.assets | Where-Object { $_.name -ceq $upstreamFile -and $_.state -eq 'uploaded' })
if ($release.draft -or $release.tag_name -cne $env:UPSTREAM -or $assets.Count -ne 1 -or
    $assets[0].digest -notmatch '^sha256:[a-f0-9]{64}$') {
    throw "No verified GitHub asset digest for $upstreamFile"
}
$official = Join-Path $env:RUNNER_TEMP $upstreamFile
curl.exe --fail --silent --show-error --location --retry 3 "$base/$upstreamFile" --output $official
if ($LASTEXITCODE -ne 0) { throw "Cannot get $upstreamFile" }
$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $official).Hash
if ("sha256:$hash" -ine $assets[0].digest -or (Get-Item -LiteralPath $official).Length -ne $assets[0].size) {
    throw "Upstream installer size or SHA256 mismatch for $upstreamFile"
}
Write-Host "Verified upstream Windows installer $upstreamFile against GitHub asset digest $hash"
$orbit = Join-Path $PWD "candidate\Orbit-$env:VERSION-x64.exe"
Confirm-ArtifactHash $orbit 'candidate\SHA256SUMS'

$before = Install-NightlyPackage $official
if ($before.Name -notlike 'T3 Code (Nightly)*') { throw 'Missing upstream installation.' }
$profiles = @("$env:USERPROFILE\.t3\userdata", "$env:APPDATA\t3code-v2")
$marker = [guid]::NewGuid().ToString()
foreach ($directory in $profiles) {
    [void][IO.Directory]::CreateDirectory($directory)
    [IO.File]::WriteAllText((Join-Path $directory "$marker.txt"), $marker)
}
$after = Install-NightlyPackage $orbit
if ($before.Key -ne $after.Key -or $before.Directory -ne $after.Directory -or $after.Name -notlike 'Orbit (Nightly)*') {
    throw 'The Orbit installer did not replace the original Windows registration in place.'
}
foreach ($directory in $profiles) {
    if ([IO.File]::ReadAllText((Join-Path $directory "$marker.txt")) -ne $marker) {
        throw "Profile check failed for $directory"
    }
}
$feed = Get-Content -LiteralPath (Join-Path $after.Directory 'resources\app-update.yml')
foreach ($line in @('provider: github', 'owner: 11Godlike11', 'repo: t3codex', 'channel: nightly')) {
    if ($feed -cnotcontains $line) { throw "Incorrect installed update configuration. Expected $line" }
}
Write-Host 'Upgrade passed. One registration, original launcher path, both profiles preserved, fork feed verified.'
