@echo off
rem LocalDrop - Windows app launcher
if not exist "%~dp0LocalDrop.exe" (
  echo LocalDrop.exe not found next to this file.
  pause
  exit /b 1
)
start "" "%~dp0LocalDrop.exe"
