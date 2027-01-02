@echo off
setlocal DisableDelayedExpansion
REM Keep file paths out of the command text, including spaces, & and !.
set "SCRIPT_DIR=%~dp0"
if /I "%SCRIPT_DIR:~0,11%"=="\\Mac\Home\" (
    if exist "Z:\" (
        set "SCRIPT_DIR=Z:\%SCRIPT_DIR:~11%"
    ) else if exist "C:\Mac\Home\" (
        set "SCRIPT_DIR=C:\Mac\Home\%SCRIPT_DIR:~11%"
    )
)
set "DAEMON_PY=%SCRIPT_DIR%codesys_anywhere_daemon.py"
if /I "%~1"=="--headless" set "CODESYS_HEADLESS=1"
set "CA_PROBE_ONLY="
if /I "%~1"=="--probe" set "CA_PROBE_ONLY=1"
if not exist "%DAEMON_PY%" exit /b 14

REM One Windows PowerShell command so default Restricted policies need no change.
REM Explicit override, registered executable, then legacy SP15 installation folders.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command ^
  "$ErrorActionPreference='Stop'; $q=[char]34; $exe=$env:CODESYS_EXE; $name=$env:CODESYS_PROFILE;" ^
  "function ValidExe($p) { return ($p -and [IO.Path]::IsPathRooted($p) -and [IO.Path]::GetFileName($p) -eq 'CODESYS.exe' -and (Test-Path -LiteralPath $p -PathType Leaf)) };" ^
  "if (!$exe) { foreach ($root in 'HKLM:\SOFTWARE','HKLM:\SOFTWARE\WOW6432Node') {" ^
  "  $key=Get-Item -LiteralPath ($root+'\Microsoft\Windows\CurrentVersion\App Paths\CODESYS.exe') -ErrorAction SilentlyContinue;" ^
  "  if ($key) { $p=([string]$key.GetValue('')).Trim($q); if (ValidExe $p) { $exe=$p; break } }" ^
  "} };" ^
  "if (!$exe) { $roots=@($env:ProgramW6432,$env:ProgramFiles,[Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) | Where-Object { $_ } | Select-Object -Unique;" ^
  "  :legacy foreach ($dir in 'CODESYS 3.5.15.40','CODESYS 3.5.15.0','CODESYS','3S CODESYS','CODESYS*','3S CODESYS*') { foreach ($root in $roots) {" ^
  "    $hit=Get-Item -Path ($root+'\'+$dir+'\CODESYS\Common\CODESYS.exe') -ErrorAction SilentlyContinue | Where-Object { !$_.PSIsContainer } | Select-Object -First 1;" ^
  "    if ($hit) { $exe=$hit.FullName; break legacy }" ^
  "  } }" ^
  "}; if (!(ValidExe $exe)) { Write-Output 'CODESYS_EXE_NOT_FOUND'; exit 12 };" ^
  "if (!$name) { $names=@(); try {" ^
  "  $shell=New-Object -ComObject WScript.Shell; $pattern='(?:^|\s)--profile\s*=\s*'+$q+'([^'+$q+']+)'+$q;" ^
  "  foreach ($folder in 'CommonPrograms','Programs') { $base=[Environment]::GetFolderPath($folder); if (!$base) { continue };" ^
  "    $links=Get-ChildItem -Path ($base+'\CODESYS*\*CODESYS*.lnk'),($base+'\CODESYS*\*\*CODESYS*.lnk') -ErrorAction SilentlyContinue;" ^
  "    foreach ($link in $links) { $sc=$shell.CreateShortcut($link.FullName); if ($sc.TargetPath -eq $exe -and $sc.Arguments -match $pattern) { $names+=$Matches[1] } }" ^
  "  }" ^
  "} catch { Write-Warning 'Cannot inspect Start menu profiles' };" ^
  "  if (!$names.Count) { foreach ($dir in ((Split-Path $exe)+'\..\Profiles'),($env:ProgramData+'\CODESYS\Profiles')) {" ^
  "    $names=@(Get-ChildItem -LiteralPath $dir -File -Filter '*.profile' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty BaseName); if ($names.Count) { break }" ^
  "  } };" ^
  "  $names=@($names | Sort-Object -Unique); if ($names.Count -gt 1) { Write-Output 'CODESYS_PROFILE_AMBIGUOUS'; exit 13 }; if ($names.Count) { $name=$names[0] }" ^
  "}; if ($name -and ($name.Contains($q) -or $name.EndsWith('\'))) { exit 13 };" ^
  "$params=@(); if ($name) { $params+='--profile='+$q+$name+$q }; $style='Normal';" ^
  "if ($env:CODESYS_HEADLESS -eq '1') { $params+='--noUI'; $style='Minimized' };" ^
  "$params+='--runscript='+$q+$env:DAEMON_PY+$q; Write-Output $exe; Write-Output $params;" ^
  "$background=($style -eq 'Normal' -and $env:CA_BACKGROUND -eq '1');" ^
  "if ($env:CA_PROBE_ONLY) { Write-Output ('Background='+$background); exit 0 };" ^
  "if ($background) {" ^
  "  $line=$q+$exe+$q+' '+($params -join ' ');" ^
  "  if ($line.Contains([char]37)) { exit 15 };" ^
  "  try { $ws=New-Object -ComObject WScript.Shell; $ws.Run($line,7,$false); exit 0 } catch { exit 15 }" ^
  "};" ^
  "try { Start-Process -FilePath $exe -ArgumentList $params -WindowStyle $style -ErrorAction Stop } catch { Write-Output $_.Exception.Message; exit 15 }"
exit /b %errorlevel%
