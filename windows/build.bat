@echo off
setlocal
cd /d "%~dp0"
set CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe
if not exist "%CSC%" set CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe
if not exist "%CSC%" (
  echo Could not find the .NET Framework C# compiler ^(csc.exe^).
  exit /b 1
)
if not exist "assets\icon.ico" (
  where node >nul 2>nul
  if not errorlevel 1 node make-ico.js
)
"%CSC%" /nologo /target:winexe /optimize+ /out:..\LocalDrop.exe /win32icon:assets\icon.ico ^
  /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll ^
  /resource:..\public\index.html,ui_index_html ^
  /resource:..\public\app.js,ui_app_js ^
  /resource:..\public\style.css,ui_style_css ^
  /resource:..\public\manifest.webmanifest,ui_manifest_webmanifest ^
  /resource:..\public\icon.png,ui_icon_png ^
  /resource:..\public\apple-touch-icon.png,ui_apple_touch_icon_png ^
  /resource:assets\icon.ico,ui_icon_ico ^
  AssemblyInfo.cs Server.cs Program.cs
if errorlevel 1 exit /b 1
echo Built ..\LocalDrop.exe
