@echo off
REM ============================================================================
REM CODESYS Anywhere — Windows One-Click Daemon Launcher
REM Launches CODESYS V3.5 and automatically attaches codesys_anywhere_daemon.py
REM ============================================================================
setlocal EnableDelayedExpansion

set "SCRIPT_DIR=%~dp0"
set "DAEMON_PY=%SCRIPT_DIR%codesys_anywhere_daemon.py"

if defined CODESYS_EXE (
    if exist "%CODESYS_EXE%" goto :launch
)

for %%P in (
    "C:\Program Files\CODESYS 3.5.15.40\CODESYS\Common\CODESYS.exe"
    "C:\Program Files (x86)\CODESYS 3.5.15.40\CODESYS\Common\CODESYS.exe"
    "C:\Program Files\CODESYS\CODESYS\Common\CODESYS.exe"
    "C:\Program Files (x86)\3S CODESYS\CODESYS\Common\CODESYS.exe"
) do (
    if exist "%%~P" (
        set "CODESYS_EXE=%%~P"
        goto :launch
    )
)

for /d %%D in ("C:\Program Files\CODESYS*" "C:\Program Files (x86)\CODESYS*" "C:\Program Files (x86)\3S CODESYS*") do (
    if exist "%%~D\CODESYS\Common\CODESYS.exe" (
        set "CODESYS_EXE=%%~D\CODESYS\Common\CODESYS.exe"
        goto :launch
    )
)

echo [ERROR] Could not auto-detect CODESYS.exe. Set CODESYS_EXE environment variable first.
exit /b 1

:launch
echo [CODESYS Anywhere] Starting CODESYS with background daemon...
echo   Executable : "%CODESYS_EXE%"
echo   Daemon     : "%DAEMON_PY%"
if defined CODESYS_PROFILE (
    start "" "%CODESYS_EXE%" --profile="%CODESYS_PROFILE%" --runscript="%DAEMON_PY%"
) else (
    start "" "%CODESYS_EXE%" --runscript="%DAEMON_PY%"
)
endlocal
