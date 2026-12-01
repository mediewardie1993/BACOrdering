@echo off
title BAC Cafe Server
cd /d "%~dp0app"
set "BAC_DATA_DIR=%ProgramData%\BAC Cafe\data"
rem Start the USB NFC card reader helper (minimised). Close old copies first.
taskkill /F /FI "WINDOWTITLE eq BAC Card Reader*" >nul 2>&1
start "BAC Card Reader" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0nfc-reader.ps1"
echo Starting the Begin Again Cafe server...
echo.
"%~dp0runtime\node.exe" server.js
echo.
echo The server has stopped. Press any key to close this window.
pause >nul
