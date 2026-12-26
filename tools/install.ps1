#Requires -Version 7.0
<#
    Builds the extension package, installs it into VS Code, reloads the
    windows that run another build, and verifies the outcome.

      pwsh .\alam-analyzer\tools\install.ps1
      pwsh .\alam-analyzer\tools\install.ps1 -Reload Restart
      pwsh .\alam-analyzer\tools\install.ps1 -CodeCommand code-insiders

    Stages, each of which stops the script on failure:
      check     manifest fields, contributed paths, JSON validity,
                localisation placeholders, node --check, node --test
      package   build\<name>-<version>.vsix with integrity.json inside;
                the archive is read back and compared entry by entry
      install   <CodeCommand> --install-extension <vsix> --force
      verify    the extension is listed under its version and every
                installed file matches its packaged hash
      reload    Signal   write the build identifier to
                         ~/.alam-analyzer/reload.signal; hosts of another
                         build reload their windows
                Restart  close every window through its close message and
                         start VS Code again; Windows only; no process is
                         terminated
                Auto     Signal when a host of another build is live,
                         otherwise nothing
                None     nothing
      liveness  wait until no live host reports another build

    The script needs no network access and no npm package. node is used
    for syntax checks and tests when it is on PATH.
#>
[CmdletBinding()]
param(
    [string] $CodeCommand = 'code',
    [ValidateSet('Auto', 'Signal', 'Restart', 'None')]
    [string] $Reload = 'Auto',
    [string] $ExtensionsDir = '',
    [string] $ProcessName = '',
    [int] $TimeoutSeconds = 30,
    [switch] $SkipTests
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression

$root = Split-Path -Parent $PSScriptRoot
$utf8 = [System.Text.UTF8Encoding]::new($false)
$userHome = [Environment]::GetFolderPath('UserProfile')
$stateDir = Join-Path $userHome '.alam-analyzer'
$hostsDir = Join-Path $stateDir 'hosts'
$signalFile = Join-Path $stateDir 'reload.signal'
$script:notices = 0

function Write-Step { param([string] $Tag, [string] $Text, [string] $Color = 'Green')
    Write-Host ("{0,-14} {1}" -f $Tag, $Text) -ForegroundColor $Color }

function Write-Notice { param([string] $Text)
    $script:notices++
    Write-Step 'notice' $Text 'Yellow' }

function Stop-Install { param([string] $Text)
    Write-Host ''
    Write-Step 'FAILED' $Text 'Red'
    exit 1 }

function Get-Sha256 { param([byte[]] $Bytes)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { return (($sha.ComputeHash($Bytes) | ForEach-Object { $_.ToString('x2') }) -join '') }
    finally { $sha.Dispose() } }

function ConvertTo-XmlText { param([string] $Text)
    return [System.Security.SecurityElement]::Escape($Text) }

# Runs a native command with its error stream merged into its output. The preference is relaxed for the call: under 'Stop' a line on the error stream of a native command ends the script on PowerShell 7.0 and 7.1.
function Invoke-Native { param([string] $File, [string[]] $Arguments)
    $ErrorActionPreference = 'Continue'
    $lines = @(& $File @Arguments 2>&1 | ForEach-Object { "$_" })
    return [pscustomobject]@{ Code = $LASTEXITCODE; Lines = $lines } }

# Host records whose process is alive. A record of a dead process is removed; a record that does not parse is left alone, since it may be mid-write.
function Get-LiveHosts {
    $result = @()
    if (-not (Test-Path -LiteralPath $hostsDir -PathType Container)) { return $result }
    foreach ($file in Get-ChildItem -LiteralPath $hostsDir -Filter '*.json' -File) {
        try { $record = Get-Content -LiteralPath $file.FullName -Raw | ConvertFrom-Json } catch { continue }
        if ($record.pid -isnot [long] -and $record.pid -isnot [int]) { continue }
        if ($null -eq (Get-Process -Id $record.pid -ErrorAction SilentlyContinue)) {
            Remove-Item -LiteralPath $file.FullName -Force -ErrorAction SilentlyContinue
            continue
        }
        $result += $record
    }
    return $result }

# A manifest as VS Code may have rewritten it: the '__metadata' member some versions add is dropped and the rest is reserialised, so two manifests compare equal exactly when their content is.
function Get-CanonicalManifest { param([byte[]] $Bytes)
    $object = $utf8.GetString($Bytes) | ConvertFrom-Json
    $object.PSObject.Properties.Remove('__metadata')
    return ($object | ConvertTo-Json -Depth 64 -Compress) }

# ----------------------------------------------------------------------
# Collect
# ----------------------------------------------------------------------

# The package is a whitelist: tests, tools, and build output never enter it. Names are relative, forward-slashed, and ordinally sorted, which makes the build identifier a function of content alone.
$entries = [System.Collections.Generic.SortedDictionary[string, byte[]]]::new([System.StringComparer]::Ordinal)
foreach ($name in @('package.json', 'language-configuration.json', 'README.md')) {
    $full = Join-Path $root $name
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { Stop-Install "$name is missing" }
    $entries[$name] = [System.IO.File]::ReadAllBytes($full)
}
foreach ($file in Get-ChildItem -LiteralPath $root -Filter 'package.nls*.json' -File) {
    $entries[$file.Name] = [System.IO.File]::ReadAllBytes($file.FullName)
}
foreach ($directory in @('src', 'syntaxes', 'l10n', 'assets')) {
    $full = Join-Path $root $directory
    if (-not (Test-Path -LiteralPath $full -PathType Container)) { continue }
    foreach ($file in Get-ChildItem -LiteralPath $full -Recurse -File) {
        $relative = [System.IO.Path]::GetRelativePath($root, $file.FullName) -replace '\\', '/'
        $entries[$relative] = [System.IO.File]::ReadAllBytes($file.FullName)
    }
}

function Get-EntryText { param([string] $Name)
    return $utf8.GetString($entries[$Name]) }

function Resolve-EntryName { param([string] $Path)
    return (($Path -replace '\\', '/') -replace '^\./', '') }

# ----------------------------------------------------------------------
# Check
# ----------------------------------------------------------------------

foreach ($name in @($entries.Keys)) {
    if (-not $name.EndsWith('.json')) { continue }
    try { $null = Get-EntryText $name | ConvertFrom-Json -AsHashtable }
    catch { Stop-Install "$name is not valid JSON: $($_.Exception.Message)" }
}

$manifest = Get-EntryText 'package.json' | ConvertFrom-Json
foreach ($field in @('name', 'publisher', 'version', 'main')) {
    if ([string]::IsNullOrWhiteSpace($manifest.$field)) { Stop-Install "package.json lacks '$field'" }
}
if ($manifest.version -notmatch '^\d+\.\d+\.\d+$') { Stop-Install "version '$($manifest.version)' is not major.minor.patch" }
$engine = $manifest.engines.vscode
if ([string]::IsNullOrWhiteSpace($engine)) { Stop-Install "package.json lacks 'engines.vscode'" }

$referenced = @($manifest.main)
if ($manifest.icon) {
    if (-not ([string] $manifest.icon).ToLowerInvariant().EndsWith('.png')) {
        Stop-Install "the icon '$($manifest.icon)' is not a PNG file"
    }
    $referenced += $manifest.icon
}
foreach ($language in @($manifest.contributes.languages)) {
    if ($null -eq $language) { continue }
    if ($language.configuration) { $referenced += $language.configuration }
    if ($language.icon) {
        foreach ($path in @($language.icon.light, $language.icon.dark)) {
            if ($path) { $referenced += $path }
        }
    }
}

$placeholders = @([regex]::Matches((Get-EntryText 'package.json'), '"%([^%"]+)%"') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)
if ($placeholders.Count -gt 0 -and -not $entries.ContainsKey('package.nls.json')) {
    Stop-Install 'package.json uses placeholders but package.nls.json is missing'
}
foreach ($name in @($entries.Keys | Where-Object { $_ -match '^package\.nls(\.[A-Za-z-]+)?\.json$' })) {
    $bundle = Get-EntryText $name | ConvertFrom-Json -AsHashtable
    foreach ($key in $placeholders) {
        if (-not $bundle.ContainsKey($key)) { Stop-Install "$name lacks the key '$key'" }
    }
}
Write-Step 'checked' ("manifest, {0} files, {1} placeholders" -f $entries.Count, $placeholders.Count)

$node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($null -eq $node) {
    Write-Notice 'node is not on PATH; syntax checks and tests are skipped'
} else {
    foreach ($name in @($entries.Keys | Where-Object { $_.EndsWith('.js') })) {
        $run = Invoke-Native $node.Source @('--check', (Join-Path $root $name))
        if ($run.Code -ne 0) {
            $run.Lines | ForEach-Object { Write-Host "    $_" }
            Stop-Install "$name does not parse"
        }
    }
    Write-Step 'checked' 'node --check'
    if ($SkipTests) {
        Write-Notice 'tests skipped by -SkipTests'
    } else {
        Push-Location $root
        try { $run = Invoke-Native $node.Source @('--test') } finally { Pop-Location }
        if ($run.Code -ne 0) {
            $run.Lines | ForEach-Object { Write-Host "    $_" }
            Stop-Install 'node --test reported failures'
        }
        Write-Step 'tested' 'node --test'
    }
}

# ----------------------------------------------------------------------
# Package
# ----------------------------------------------------------------------

$hashes = [ordered]@{}
$lines = [System.Collections.Generic.List[string]]::new()
foreach ($pair in $entries.GetEnumerator()) {
    $hash = Get-Sha256 $pair.Value
    $hashes[$pair.Key] = $hash
    $lines.Add("$($pair.Key) $hash")
}
$build = Get-Sha256 ($utf8.GetBytes(($lines -join "`n")))
$entries['integrity.json'] = $utf8.GetBytes(([ordered]@{ build = $build; files = $hashes } | ConvertTo-Json -Depth 4))

$defaultBundle = if ($entries.ContainsKey('package.nls.json')) { Get-EntryText 'package.nls.json' | ConvertFrom-Json -AsHashtable } else { @{} }
$description = [string] $manifest.description
if ($description -match '^%(.+)%$' -and $defaultBundle.ContainsKey($Matches[1])) { $description = [string] $defaultBundle[$Matches[1]] }
$displayName = if ($manifest.displayName) { [string] $manifest.displayName } else { [string] $manifest.name }

$vsixManifest = @(
    '<?xml version="1.0" encoding="utf-8"?>'
    '<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">'
    '  <Metadata>'
    ('    <Identity Language="en-US" Id="{0}" Version="{1}" Publisher="{2}" />' -f (ConvertTo-XmlText $manifest.name), (ConvertTo-XmlText $manifest.version), (ConvertTo-XmlText $manifest.publisher))
    ('    <DisplayName>{0}</DisplayName>' -f (ConvertTo-XmlText $displayName))
    ('    <Description xml:space="preserve">{0}</Description>' -f (ConvertTo-XmlText $description))
    '    <Tags></Tags>'
    ('    <Categories>{0}</Categories>' -f (ConvertTo-XmlText (@($manifest.categories) -join ',')))
    '    <GalleryFlags>Public</GalleryFlags>'
    '    <Properties>'
    ('      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="{0}" />' -f (ConvertTo-XmlText $engine))
    '      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />'
    '      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />'
    '      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace" />'
    '      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />'
    '    </Properties>'
    '  </Metadata>'
    '  <Installation>'
    '    <InstallationTarget Id="Microsoft.VisualStudio.Code" />'
    '  </Installation>'
    '  <Dependencies />'
    '  <Assets>'
    '    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />'
    '    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />'
    '  </Assets>'
    '</PackageManifest>'
) -join "`n"

$contentTypes = [ordered]@{ '.vsixmanifest' = 'text/xml' }
foreach ($name in $entries.Keys) {
    $extension = [System.IO.Path]::GetExtension($name).ToLowerInvariant()
    if ($extension -eq '' -or $contentTypes.Contains($extension)) { continue }
    $contentTypes[$extension] = switch ($extension) {
        '.json' { 'application/json' }
        '.js' { 'application/javascript' }
        '.md' { 'text/markdown' }
        '.png' { 'image/png' }
        '.svg' { 'image/svg+xml' }
        default { 'application/octet-stream' }
    }
}
$typeLines = @('<?xml version="1.0" encoding="utf-8"?>', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">')
foreach ($pair in $contentTypes.GetEnumerator()) {
    $typeLines += ('  <Default Extension="{0}" ContentType="{1}" />' -f $pair.Key, $pair.Value)
}
$typeLines += '</Types>'

$archive = [ordered]@{}
$archive['extension.vsixmanifest'] = $utf8.GetBytes($vsixManifest)
$archive['[Content_Types].xml'] = $utf8.GetBytes(($typeLines -join "`n"))
foreach ($pair in $entries.GetEnumerator()) { $archive['extension/' + $pair.Key] = $pair.Value }

$buildDir = Join-Path $root 'build'
New-Item -ItemType Directory -Path $buildDir -Force | Out-Null
$vsix = Join-Path $buildDir ("{0}-{1}.vsix" -f $manifest.name, $manifest.version)

$stream = [System.IO.File]::Open($vsix, [System.IO.FileMode]::Create)
try {
    $zip = [System.IO.Compression.ZipArchive]::new($stream, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($pair in $archive.GetEnumerator()) {
            $target = $zip.CreateEntry($pair.Key, [System.IO.Compression.CompressionLevel]::Optimal).Open()
            try { $target.Write($pair.Value, 0, $pair.Value.Length) } finally { $target.Dispose() }
        }
    } finally { $zip.Dispose() }
} finally { $stream.Dispose() }

# The archive is read back: what is installed is the file on disk, not the entries in memory.
$stream = [System.IO.File]::OpenRead($vsix)
try {
    $zip = [System.IO.Compression.ZipArchive]::new($stream, [System.IO.Compression.ZipArchiveMode]::Read)
    try {
        if ($zip.Entries.Count -ne $archive.Count) { Stop-Install "the archive holds $($zip.Entries.Count) entries; $($archive.Count) were written" }
        foreach ($entry in $zip.Entries) {
            if (-not $archive.Contains($entry.FullName)) { Stop-Install "the archive holds an unexpected entry '$($entry.FullName)'" }
            $source = $entry.Open()
            $memory = [System.IO.MemoryStream]::new()
            try { $source.CopyTo($memory) } finally { $source.Dispose() }
            if ((Get-Sha256 $memory.ToArray()) -ne (Get-Sha256 $archive[$entry.FullName])) {
                Stop-Install "the archive entry '$($entry.FullName)' does not match its source"
            }
        }
    } finally { $zip.Dispose() }
} finally { $stream.Dispose() }
Write-Step 'packaged' ("{0}  ({1} entries, build {2})" -f (Split-Path $vsix -Leaf), $archive.Count, $build.Substring(0, 12))

# ----------------------------------------------------------------------
# Install
# ----------------------------------------------------------------------

$code = Get-Command $CodeCommand -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($null -eq $code) { Stop-Install "'$CodeCommand' is not on PATH" }
$leaf = [System.IO.Path]::GetFileNameWithoutExtension($CodeCommand).ToLowerInvariant()
$identity = ("{0}.{1}" -f $manifest.publisher, $manifest.name).ToLowerInvariant()

# The live hosts are read before the install: they are the windows the reload stage answers for.
$before = @(Get-LiveHosts)

$run = Invoke-Native $code.Source @('--install-extension', $vsix, '--force')
$run.Lines | ForEach-Object { Write-Host "    $_" -ForegroundColor DarkGray }
if ($run.Code -ne 0) { Stop-Install "'$CodeCommand --install-extension' exited with code $($run.Code)" }
Write-Step 'installed' ("{0}@{1}" -f $identity, $manifest.version)

# ----------------------------------------------------------------------
# Verify
# ----------------------------------------------------------------------

$run = Invoke-Native $code.Source @('--list-extensions', '--show-versions')
if ($run.Code -ne 0) { Stop-Install "'$CodeCommand --list-extensions' exited with code $($run.Code)" }
$expected = "$identity@$($manifest.version)"
if (@($run.Lines | Where-Object { $_.Trim() -ieq $expected }).Count -eq 0) {
    Stop-Install "$expected is not among the installed extensions"
}

if ($ExtensionsDir -eq '') {
    if ($env:VSCODE_EXTENSIONS) {
        $ExtensionsDir = $env:VSCODE_EXTENSIONS
    } else {
        $dataFolder = switch ($leaf) {
            'code' { '.vscode' }
            'code-insiders' { '.vscode-insiders' }
            'codium' { '.vscode-oss' }
            default { $null }
        }
        if ($null -eq $dataFolder) { Stop-Install "the extensions directory of '$CodeCommand' is not known; pass -ExtensionsDir" }
        $ExtensionsDir = Join-Path (Join-Path $userHome $dataFolder) 'extensions'
    }
}
$installed = Join-Path $ExtensionsDir ("{0}-{1}" -f $identity, $manifest.version)
if (-not (Test-Path -LiteralPath $installed -PathType Container)) {
    Stop-Install "the installation directory '$installed' does not exist; pass -ExtensionsDir when the editor uses another one"
}

$problems = @()
foreach ($pair in $entries.GetEnumerator()) {
    $path = Join-Path $installed $pair.Key
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { $problems += "missing   $($pair.Key)"; continue }
    $bytes = [System.IO.File]::ReadAllBytes($path)
    if ((Get-Sha256 $bytes) -eq (Get-Sha256 $pair.Value)) { continue }
    if ($pair.Key -eq 'package.json' -and (Get-CanonicalManifest $bytes) -eq (Get-CanonicalManifest $pair.Value)) { continue }
    $problems += "differs   $($pair.Key)"
}
if ($problems.Count -gt 0) {
    $problems | ForEach-Object { Write-Host "    $_" -ForegroundColor Red }
    Stop-Install "$($problems.Count) installed file(s) do not match the package"
}
Write-Step 'verified' ("{0} files in {1}" -f $entries.Count, $installed)

# ----------------------------------------------------------------------
# Reload
# ----------------------------------------------------------------------

$stale = @($before | Where-Object { $_.build -ne $build })
$mode = $Reload
if ($mode -eq 'Auto') { $mode = if ($stale.Count -gt 0) { 'Signal' } else { 'None' } }
$deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)

function Wait-FreshHost {
    do {
        if (@(Get-LiveHosts | Where-Object { $_.build -eq $build }).Count -gt 0) { return $true }
        Start-Sleep -Milliseconds 500
    } until ([DateTime]::UtcNow -ge $deadline)
    return $false }

switch ($mode) {
    'None' {
        if ($before.Count -eq 0) {
            Write-Step 'reload' 'no window runs the extension; the next ALAM document activates this build' 'DarkGray'
        } elseif ($stale.Count -eq 0) {
            Write-Step 'reload' ("{0} window(s) already run this build" -f $before.Count) 'DarkGray'
        } else {
            Write-Notice ("{0} window(s) run another build and were not reloaded" -f $stale.Count)
        }
    }
    'Signal' {
        New-Item -ItemType Directory -Path $stateDir -Force | Out-Null
        [System.IO.File]::WriteAllText($signalFile, $build, $utf8)
        Write-Step 'signalled' ("{0} window(s) run another build" -f $stale.Count)
        do {
            Start-Sleep -Milliseconds 500
            $remaining = @(Get-LiveHosts | Where-Object { $_.build -ne $build })
        } until ($remaining.Count -eq 0 -or [DateTime]::UtcNow -ge $deadline)
        if ($remaining.Count -gt 0) {
            $ids = ($remaining | ForEach-Object { $_.pid }) -join ', '
            Stop-Install "host(s) $ids still run another build after $TimeoutSeconds s; check alamAnalyzer.development.reloadOnInstall or use -Reload Restart"
        }
        if ($stale.Count -gt 0) {
            if (Wait-FreshHost) { Write-Step 'live' 'a reloaded window reports this build' }
            else { Write-Notice 'the windows reloaded, but none has activated the extension yet' }
        }
    }
    'Restart' {
        if (-not $IsWindows) { Stop-Install '-Reload Restart is implemented for Windows only; use -Reload Signal' }
        # A restart from the integrated terminal would close the terminal that runs this script before the editor is started again.
        if ($env:TERM_PROGRAM -eq 'vscode') { Stop-Install '-Reload Restart must run from a terminal outside VS Code' }
        if ($ProcessName -eq '') {
            $ProcessName = switch ($leaf) {
                'code' { 'Code' }
                'code-insiders' { 'Code - Insiders' }
                'codium' { 'VSCodium' }
                default { '' }
            }
        }
        if ($ProcessName -eq '') { Stop-Install "the process name of '$CodeCommand' is not known; pass -ProcessName" }
        # One process owns every window and exposes one handle at a time, so the close message is repeated until no process is left.
        do {
            $running = @(Get-Process -Name $ProcessName -ErrorAction SilentlyContinue)
            foreach ($process in $running) {
                if ($process.MainWindowHandle -ne [IntPtr]::Zero) { $null = $process.CloseMainWindow() }
            }
            if ($running.Count -gt 0) { Start-Sleep -Milliseconds 500 }
        } until ($running.Count -eq 0 -or [DateTime]::UtcNow -ge $deadline)
        if ($running.Count -gt 0) {
            Stop-Install "'$ProcessName' did not exit within $TimeoutSeconds s; a prompt for unsaved changes may be open. No process was terminated"
        }
        Start-Process -FilePath $code.Source -WindowStyle Hidden
        Write-Step 'restarted' $ProcessName
        $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
        if ($before.Count -gt 0) {
            if (Wait-FreshHost) { Write-Step 'live' 'a restored window reports this build' }
            else { Write-Notice 'the editor restarted, but no window has activated the extension yet' }
        }
    }
}

Write-Host ''
Write-Host ("done: {0}@{1}, build {2}, {3} notice(s)." -f $identity, $manifest.version, $build.Substring(0, 12), $script:notices) -ForegroundColor Cyan
exit 0