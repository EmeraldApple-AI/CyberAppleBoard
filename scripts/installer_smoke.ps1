param(
    [string]$Setup = (Join-Path (Split-Path $PSScriptRoot -Parent) 'dist\CyberAppleBoard-Setup-0.1.0-win64.exe')
)
$ErrorActionPreference = 'Stop'
if (!(Test-Path -LiteralPath $Setup)) { throw "setup exe not found: $Setup" }
$dir = Join-Path $env:TEMP ("cboard-installer-smoke-" + [guid]::NewGuid().ToString('N'))
$verFile = Join-Path $env:TEMP ("cboard-installer-version-" + [guid]::NewGuid().ToString('N') + '.txt')
$ws = New-Object -ComObject WScript.Shell
$desk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'CyberApple Board.lnk'
$progs = Join-Path ([Environment]::GetFolderPath('Programs')) 'CyberApple Board.lnk'
$regKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\CyberAppleBoard'
try {
    $p = Start-Process -FilePath $Setup -ArgumentList '/S', "/D=$dir" -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "installer exit code $($p.ExitCode)" }
    foreach ($rel in @('CyberAppleBoard.exe', 'Uninstall.exe', 'README.md', 'LICENSE', 'samples\cyberapple-welcome.cboard', 'docs\MCP.md', 'docs\HTTP_API.md', 'docs\ARCHIVE_FORMAT.md', 'docs\PACKAGING.md', 'docs\cyberapple-board.png')) {
        if (!(Test-Path -LiteralPath (Join-Path $dir $rel))) { throw "installed file missing: $rel" }
    }
    foreach ($lnk in @($desk, $progs)) {
        if (!(Test-Path -LiteralPath $lnk)) { throw "shortcut missing: $lnk" }
        $s = $ws.CreateShortcut($lnk)
        if ($s.TargetPath -ne (Join-Path $dir 'CyberAppleBoard.exe')) { throw "shortcut target mismatch: $($s.TargetPath)" }
        if ($s.WorkingDirectory -ne $dir) { throw "shortcut working dir mismatch: $($s.WorkingDirectory)" }
    }
    $props = Get-ItemProperty -Path $regKey
    if ($props.DisplayName -ne 'CyberApple Board') { throw "bad DisplayName: $($props.DisplayName)" }
    if ($props.DisplayVersion -ne '0.1.0') { throw "bad DisplayVersion: $($props.DisplayVersion)" }
    if ($props.InstallLocation -ne $dir) { throw "bad InstallLocation: $($props.InstallLocation)" }
    if ($props.QuietUninstallString -notmatch 'Uninstall\.exe') { throw "bad QuietUninstallString" }
    # A GUI-subsystem executable must be waited on explicitly; PowerShell's & operator does not
    # capture stdout from GUI apps. Start-Process redirects the version text reliably.
    $vp = Start-Process -FilePath (Join-Path $dir 'CyberAppleBoard.exe') -ArgumentList '--version' -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput $verFile
    if ($vp.ExitCode -ne 0) { throw "installed --version exit code $($vp.ExitCode)" }
    $ver = (Get-Content -LiteralPath $verFile -Raw).Trim()
    if ($ver -ne 'CyberAppleBoard 0.1.0') { throw "bad --version output: [$ver]" }

    $u = Start-Process -FilePath (Join-Path $dir 'Uninstall.exe') -ArgumentList '/uninstall', '/S' -Wait -PassThru
    if ($u.ExitCode -ne 0) { throw "uninstaller exit code $($u.ExitCode)" }
    $gone = $false
    for ($i = 0; $i -lt 40; $i++) {
        Start-Sleep -Milliseconds 250
        if (!(Test-Path -LiteralPath $dir)) { $gone = $true; break }
    }
    if (!$gone) { throw "install folder still present after uninstall: $dir" }
    if ((Test-Path -LiteralPath $desk) -or (Test-Path -LiteralPath $progs)) { throw "shortcuts still present after uninstall" }
    if (Test-Path -LiteralPath $regKey) { throw "uninstall registry entry still present" }
    Write-Output "INSTALLER SMOKE OK exit=0 files=10 shortcuts=2 registry=ok uninstall=clean dir=$dir"
} finally {
    if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue }
    if (Test-Path -LiteralPath $verFile) { Remove-Item -LiteralPath $verFile -Force -ErrorAction SilentlyContinue }
    if (Test-Path -LiteralPath $regKey) { Remove-Item -LiteralPath $regKey -Recurse -Force -ErrorAction SilentlyContinue }
    foreach ($lnk in @($desk, $progs)) { if (Test-Path -LiteralPath $lnk) { Remove-Item -LiteralPath $lnk -Force -ErrorAction SilentlyContinue } }
}
