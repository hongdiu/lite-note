@echo off
setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0"

set "ROOT=%CD%"
set "DIST=%ROOT%\dist"
set "EXE=%ROOT%\target\release\lite-note.exe"
set "NSIS_DIR=%ROOT%\target\release\bundle\nsis"

echo ============================================================
echo  Lite Note - One-click Windows Package
echo ============================================================

rem --- 1. Read version from tauri.conf.json ---
set "VERSION="
for /f "usebackq delims=" %%v in (`powershell -NoProfile -Command "(ConvertFrom-Json (Get-Content -Raw -Encoding UTF8 'tauri.conf.json')).version"`) do set "VERSION=%%v"
if "!VERSION!"=="" (
  echo [ERROR] Cannot read version from tauri.conf.json
  exit /b 1
)
echo [1/4] Version: !VERSION!

rem --- 2. Rebuild dist so no old package is mistaken for a new one ---
if exist "%DIST%" rmdir /s /q "%DIST%"
if errorlevel 1 (
  echo [ERROR] Cannot clean old dist directory: %DIST%
  exit /b 1
)
mkdir "%DIST%"
if errorlevel 1 (
  echo [ERROR] Cannot create dist directory: %DIST%
  exit /b 1
)

rem --- 3. Build release binary ---
echo [2/4] Building release binary ...
echo   最后一步链接可能要等几分钟，进度停在 489/490 属正常，请勿关闭窗口
cargo build --release
if errorlevel 1 (
  echo [ERROR] cargo build --release failed
  exit /b 1
)
if not exist "%EXE%" (
  echo [ERROR] Release binary not found: %EXE%
  exit /b 1
)

rem --- 4. Portable zip (must succeed, fallback deliverable) ---
echo [3/4] Creating portable zip ...
set "ZIP=%DIST%\LiteNote-!VERSION!-win64.zip"
powershell -NoProfile -Command "Compress-Archive -LiteralPath '%EXE%' -DestinationPath '%ZIP%' -Force"
if errorlevel 1 (
  echo [ERROR] Failed to create portable zip
  exit /b 1
)
if not exist "%ZIP%" (
  echo [ERROR] Portable zip not found: %ZIP%
  exit /b 1
)
echo [OK] Portable zip created.

rem --- 5. NSIS installer (best effort; zip already available) ---
echo [4/4] Building NSIS installer ...
rem Clear stale installer from previous runs so a failure cannot copy an old setup.exe
if exist "%NSIS_DIR%" rmdir /s /q "%NSIS_DIR%"
if errorlevel 1 (
  echo [ERROR] Cannot clean old NSIS bundle directory: %NSIS_DIR%
  echo [OK]   Portable zip is ready as a fallback deliverable: %ZIP%
  exit /b 1
)
node "%ROOT%\node_modules\@tauri-apps\cli\tauri.js" bundle -b nsis --ci
set "NSIS_RC=%ERRORLEVEL%"
set "SETUP_FOUND="
if exist "%NSIS_DIR%" (
  for /f "delims=" %%f in ('dir /b "%NSIS_DIR%\*.exe" 2^>nul') do (
    copy /y "%NSIS_DIR%\%%f" "%DIST%\" >nul
    if not errorlevel 1 set "SETUP_FOUND=%%f"
  )
)

echo ============================================================
echo  Deliverables in %DIST%
echo ============================================================
powershell -NoProfile -Command "Get-ChildItem -LiteralPath '%DIST%' -File | Sort-Object Name | ForEach-Object { '{0}  ({1:N0} bytes)' -f $_.FullName, $_.Length }"
echo.

if defined SETUP_FOUND (
  echo [OK] NSIS installer: !SETUP_FOUND!
  echo [OK] Portable zip:   LiteNote-!VERSION!-win64.zip
  echo.
  echo Note: unpack the zip and run lite-note.exe directly, or run the setup.exe to install.
  endlocal
  exit /b 0
)

echo [WARN] NSIS installer was NOT generated (tauri bundle exit code: !NSIS_RC!).
echo [WARN] Common cause: first-time NSIS toolchain download failed (network/TLS).
echo [OK]   Portable zip is ready as a fallback deliverable: %ZIP%
echo        Re-run this script once the network is available to generate the installer.
endlocal
exit /b 0
