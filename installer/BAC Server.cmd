@echo off
title BAC Cafe Server
cd /d "%~dp0app"
set "BAC_DATA_DIR=%ProgramData%\BAC Cafe\data"
echo Starting the Begin Again Cafe server...
echo.
"%~dp0runtime\node.exe" server.js
echo.
echo The server has stopped. Press any key to close this window.
pause >nul
