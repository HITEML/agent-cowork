@echo off
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\start_web.ps1" -OpenBrowser %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
    echo.
    echo [ERROR] dev-cowork failed to start - exit code: %EXIT_CODE%
    pause
)
exit /b %EXIT_CODE%
