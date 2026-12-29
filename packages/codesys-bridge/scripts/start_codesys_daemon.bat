@echo off
REM ============================================================================
REM CODESYS Anywhere — Windows One-Click Daemon Launcher (GUI & Headless Modes)
REM Auto-detects CODESYS.exe, installed CODESYS V3.5 Profile, and Parallels Z:\
REM Usage:
REM   start_codesys_daemon.bat              (Interactive CODESYS GUI + UI daemon)
REM   start_codesys_daemon.bat --headless   (Background --noUI compiler/sync daemon)
REM ============================================================================
setlocal EnableDelayedExpansion

set "RAW_DIR=%~dp0"
set "SCRIPT_DIR=%RAW_DIR%"

REM Normalize Parallels UNC share \\Mac\Home\... -> Z:\... when Z:\ is mapped
if /I "%RAW_DIR:~0,11%"=="\\Mac\Home\" (
    if exist "Z:\" (
        set "SCRIPT_DIR=Z:\%RAW_DIR:~11%"
    ) else if exist "C:\Mac\Home\" (
        set "SCRIPT_DIR=C:\Mac\Home\%RAW_DIR:~11%"
    )
)

set "DAEMON_PY=%SCRIPT_DIR%codesys_anywhere_daemon.py"
set "HEADLESS_FLAG="
if /I "%~1"=="--headless" set "HEADLESS_FLAG=--noUI"
if "%CODESYS_HEADLESS%"=="1" set "HEADLESS_FLAG=--noUI"

if defined CODESYS_EXE (
    if exist "%CODESYS_EXE%" goto :detect_profile
)

for %%P in (
    "C:\Program Files\CODESYS 3.5.15.40\CODESYS\Common\CODESYS.exe"
    "C:\Program Files\CODESYS 3.5.15.0\CODESYS\Common\CODESYS.exe"
    "C:\Program Files (x86)\CODESYS 3.5.15.40\CODESYS\Common\CODESYS.exe"
    "C:\Program Files (x86)\CODESYS 3.5.15.0\CODESYS\Common\CODESYS.exe"
    "C:\Program Files\CODESYS\CODESYS\Common\CODESYS.exe"
    "C:\Program Files (x86)\3S CODESYS\CODESYS\Common\CODESYS.exe"
) do (
    if exist "%%~P" (
        set "CODESYS_EXE=%%~P"
        goto :detect_profile
    )
)

for /d %%D in ("C:\Program Files\CODESYS*" "C:\Program Files (x86)\CODESYS*" "C:\Program Files (x86)\3S CODESYS*") do (
    if exist "%%~D\CODESYS\Common\CODESYS.exe" (
        set "CODESYS_EXE=%%~D\CODESYS\Common\CODESYS.exe"
        goto :detect_profile
    )
)

echo [ERROR] Could not auto-detect CODESYS.exe. Set CODESYS_EXE environment variable first.
exit /b 1

:detect_profile
if not defined CODESYS_PROFILE (
    for %%E in ("%CODESYS_EXE%") do set "COMMON_DIR=%%~dpE"
    for %%C in ("!COMMON_DIR!..\Profiles\*.profile" "C:\ProgramData\CODESYS\Profiles\*.profile") do (
        if exist "%%~fC" (
            set "CODESYS_PROFILE=%%~nC"
        )
    )
)

:launch
echo [CODESYS Anywhere] Launching CODESYS V3.5 Daemon...
echo   Executable : "%CODESYS_EXE%"
echo   Profile    : "%CODESYS_PROFILE%"
echo   Mode       : %HEADLESS_FLAG%
echo   Daemon     : "%DAEMON_PY%"

if defined CODESYS_PROFILE (
    if defined HEADLESS_FLAG (
        start "CODESYS Anywhere Headless Daemon" /MIN "%CODESYS_EXE%" --profile="%CODESYS_PROFILE%" --noUI --runscript="%DAEMON_PY%"
    ) else (
        start "" "%CODESYS_EXE%" --profile="%CODESYS_PROFILE%" --runscript="%DAEMON_PY%"
    )
) else (
    if defined HEADLESS_FLAG (
        start "CODESYS Anywhere Headless Daemon" /MIN "%CODESYS_EXE%" --noUI --runscript="%DAEMON_PY%"
    ) else (
        start "" "%CODESYS_EXE%" --runscript="%DAEMON_PY%"
    )
)
endlocal
