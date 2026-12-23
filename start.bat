@echo off
REM ===============================================================
REM  ClassLab launcher
REM
REM  ASCII ONLY. Do not put non-ASCII characters in this file.
REM  cmd.exe parses .bat in the system ANSI codepage; UTF-8 text
REM  (even comments) gets mangled and breaks the batch parser.
REM  Same rule as the README note about .ps1 files.
REM ===============================================================
REM
REM  Why Edge app mode instead of Electron:
REM    Electron crashes at 0xC0000005 on this AIO machine
REM    (see docs/feasibility notes, section 2.2). WebView2 / Edge is
REM    already installed and starts instantly. Nothing to install,
REM    nothing in the registry -- just copy the folder.
REM ===============================================================

setlocal
cd /d "%~dp0"

REM In the packaged folder prefer the native WebView2 host (correct taskbar identity).
REM Source-only folders without the built exe fall through to the Edge app-mode fallback below.
if exist "%~dp0ClassLab-Physics.exe" (
  start "" "%~dp0ClassLab-Physics.exe" %*
  exit /b 0
)

set "INDEX=%~dp0index.html"
if not exist "%INDEX%" goto :noindex

REM Locate Edge: prefer the usual per-machine locations.
set "EDGE="
if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not defined EDGE if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if not defined EDGE goto :noedge

REM Dedicated profile so classroom login state / extensions do not interfere.
if not defined CLAB_PROFILE set "CLAB_PROFILE=%LOCALAPPDATA%\ClassLab\browser-profile"

REM Build a file:// URL from the local path.
set "URL=file:///%INDEX:\=/%"

REM Optional: a .clab dropped onto a shortcut to this script arrives as %1.
REM (Theory only: installer/file association is not packaged yet.)
set "CLAB_FILE_ENC="
if "%~1"=="" goto :afteropen
if not exist "%~f1" goto :afteropen
set "CLAB_FILE=%~f1"
for /f "usebackq delims=" %%E in (`powershell -NoProfile -Command "[uri]::EscapeDataString($env:CLAB_FILE)"`) do set "CLAB_FILE_ENC=%%E"
:afteropen
if defined CLAB_FILE_ENC set "URL=%URL%?open=%CLAB_FILE_ENC%"

echo Starting ClassLab...
start "" "%EDGE%" --app="%URL%" --user-data-dir="%CLAB_PROFILE%" --no-first-run --no-default-browser-check --allow-file-access-from-files --window-size=1600,900
exit /b 0

:noedge
echo.
echo  [!] Microsoft Edge not found.
echo      ClassLab runs on WebView2 / Edge. Install Edge, or open
echo      index.html manually in any modern browser.
echo.
pause
exit /b 1

:noindex
echo.
echo  [!] index.html not found next to this script.
echo      Keep start.bat in the ClassLab folder.
echo.
pause
exit /b 1
