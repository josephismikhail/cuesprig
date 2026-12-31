param([Parameter(Mandatory)][string]$ArchivePath)

$ErrorActionPreference = 'Stop'
$installer = Join-Path $PSScriptRoot '../install.ps1'
$root = Join-Path ([IO.Path]::GetTempPath()) ('cuesprig-test-' + [IO.Path]::GetRandomFileName())
$destination = Join-Path $root 'extension with spaces'
$setup = @{
    InstallDirectory = $destination
    SetNativeRegistration = {
        param($RegistryKey, $HostManifest)
        if ($RegistryKey -cne 'HKEY_CURRENT_USER\Software\Google\Chrome\NativeMessagingHosts\com.cuesprig.sessions' -or
            $HostManifest -ne (Join-Path $destination 'native\com.cuesprig.sessions.json') -or
            -not (Test-Path -LiteralPath $HostManifest -PathType Leaf)) {
            throw 'Unexpected native messaging registration.'
        }
        Set-Content -LiteralPath (Join-Path $root 'registration') -Value $HostManifest -Encoding UTF8
    }
}
New-Item -ItemType Directory -Path $root | Out-Null
try {
    & {
        . $installer @setup -ArchivePath $ArchivePath -NoLaunch
        if ((Get-CuesprigExtensionId 'd:\Example Folder\Chrome\extension') -cne 'pdbglhepcncnahbbfldkpgolmgoaliio') {
            throw 'Unpacked Chrome ID calculation failed.'
        }
        $registered = Get-Content -LiteralPath (Join-Path $root 'registration') -Encoding UTF8
        $config = Get-Content -LiteralPath $registered -Encoding UTF8 -Raw | ConvertFrom-Json
        $expected = 'chrome-extension://' + (Get-CuesprigExtensionId $destination) + '/'
        if ($config.type -cne 'stdio' -or $config.name -cne 'com.cuesprig.sessions' -or
            $config.allowed_origins.Count -ne 1 -or $config.allowed_origins[0] -cne $expected -or
            $config.path -ne (Join-Path $destination 'native\cuesprig-host.exe') -or
            [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($config.path), 0, 2) -cne 'MZ' -or
            (Get-Item -LiteralPath (Join-Path $destination 'native\controls.js')).Length -eq 0) {
            throw 'Incorrect session helper or extension origin.'
        }
    }
    $manifest = Join-Path $destination 'manifest.json'
    $original = Get-Content -LiteralPath $manifest -Raw
    if (($original | ConvertFrom-Json).name -ne 'Cuesprig') { throw 'Fresh install failed.' }

    $stale = Join-Path $destination 'obsolete.js'
    Set-Content -LiteralPath $stale -Value 'Old release file'
    $failingSetup = $setup.Clone()
    $failingSetup.SetNativeRegistration = { throw 'Registration failed.' }
    try {
        & $installer @failingSetup -ArchivePath $ArchivePath -NoLaunch
        throw 'Expected a failed registration.'
    } catch { if ($_.Exception.Message -ne 'Registration failed.') { throw } }
    if (-not (Test-Path -LiteralPath $stale)) { throw 'Registration failure did not restore the old install.' }
    & $installer @setup -ArchivePath $ArchivePath -NoLaunch
    if (Test-Path -LiteralPath $stale) { throw 'Update left stale files.' }

    # Exercise the README download path without touching GitHub or the registry.
    & {
        $payload = $ArchivePath
        $published = ($original | ConvertFrom-Json).version
        $tag = 'v' + $published
        function Invoke-RestMethod {
            param($Uri)
            if ($Uri -ne 'https://api.github.com/repos/josephismikhail/cuesprig/releases/latest') { throw 'Expected latest stable release.' }
            return @{ tag_name = $tag }
        }
        function Invoke-WebRequest {
            param([switch]$UseBasicParsing, $Uri, $OutFile)
            $url = "https://github.com/josephismikhail/cuesprig/releases/download/v$published/cuesprig-chrome-$published.zip"
            if ($Uri -eq $url) { Copy-Item -LiteralPath $payload -Destination $OutFile }
            elseif ($Uri -eq "$url.sha256") { Copy-Item -LiteralPath "$payload.sha256" -Destination $OutFile }
            else { throw 'Unexpected Windows release URL.' }
        }
        & $installer @setup -NoLaunch
        $tag = 'v0.2.1'
        try {
            & $installer @setup -NoLaunch
            throw 'An old release must not replace the installed helper.'
        } catch { if ($_.Exception.Message -notmatch 'older release') { throw } }
    }

    $corrupt = Join-Path $root 'invalid.zip'
    Set-Content -LiteralPath $corrupt -Value 'Invalid archive'
    Copy-Item -LiteralPath "$ArchivePath.sha256" -Destination "$corrupt.sha256"
    $rejected = $false
    try { & $installer @setup -ArchivePath $corrupt -NoLaunch }
    catch {
        if ($_.Exception.Message -notmatch 'checksum verification') { throw }
        $rejected = $true
    }
    if (-not $rejected -or (Get-Content -LiteralPath $manifest -Raw) -ne $original) {
        throw 'A failed update must preserve the installed files.'
    }
    if (Get-ChildItem -LiteralPath $root -Filter '.cuesprig-setup-*' -Force) { throw 'Installer left staging files.' }

    $savedLocalAppData = $env:LOCALAPPDATA
    try {
        $env:LOCALAPPDATA = $root
        $chrome = Join-Path $root 'Google\Chrome\Application\chrome.exe'
        $data = Join-Path $root 'Google\Chrome\User Data'
        New-Item -ItemType Directory -Path (Split-Path -Parent $chrome), $data -Force | Out-Null
        New-Item -ItemType File -Path $chrome | Out-Null
        Set-Content -LiteralPath (Join-Path $data 'Local State') -Value @'
{"profile":{"info_cache":{"Default":{"name":"Personal"},"Profile 2":{"name":"Studio"}}}}
'@
        function Set-Clipboard { param($Value) }
        function Start-Process {
            param($FilePath, $ArgumentList)
            if ($FilePath -ne $chrome -or $ArgumentList -ne '--profile-directory="Profile 2" chrome://extensions') {
                throw 'Setup attempted to launch a different Chrome profile.'
            }
            Set-Content -LiteralPath (Join-Path $root 'launch-verified') -Value $ArgumentList
        }
        & $installer @setup -ArchivePath $ArchivePath -ChromeProfile Studio
        if (-not (Test-Path -LiteralPath (Join-Path $root 'launch-verified'))) {
            throw 'Setup did not launch the selected Chrome profile.'
        }
    } finally { $env:LOCALAPPDATA = $savedLocalAppData }
    Write-Host 'Passed: isolated host registration, update rollback, checksum verification and profile selection.'
} finally {
    $cleanup = (Resolve-Path -LiteralPath $root).ProviderPath
    if ($cleanup -eq $root -and (Split-Path -Leaf $cleanup) -like 'cuesprig-test-*') {
        Remove-Item -LiteralPath $cleanup -Recurse -Force
    }
}
