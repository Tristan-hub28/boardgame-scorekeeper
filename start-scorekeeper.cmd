@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "%~dp0scripts\start-background.ps1" -OpenBrowser
