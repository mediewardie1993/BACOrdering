@echo off
cd /d "%~dp0"
title BAC Cafe Server
rem Start the USB NFC card reader helper (minimised). Close old copies first.
taskkill /F /FI "WINDOWTITLE eq BAC Card Reader*" >nul 2>&1
start "BAC Card Reader" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0installer\nfc-reader.ps1"
node server.js
pause
